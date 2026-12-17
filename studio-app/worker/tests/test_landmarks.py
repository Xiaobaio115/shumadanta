"""R11 original-coordinate mesh contract and native CPU inference regression."""
from copy import deepcopy
import hashlib
import math
from pathlib import Path
import socket
from types import SimpleNamespace

import numpy as np
from PIL import Image
import pytest

from conftest import make_task
from test_face import Detector, row, respec
from studio_worker import face, landmarks
from studio_worker.expression import SCORES
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash

ROOT = Path(__file__).resolve().parents[2]


def task_for(data, pixels=None, **kwargs):
    # Mock faces require an actual detector-sized field, not the 8x6 render fixture.
    if pixels is None:
        pixels = np.full((64,64,3),100,np.uint8)
    task = make_task(data, pixels, kind='ANALYZE', **kwargs)
    task['job']['request'] = {'analysisVersion': landmarks.VERSION}
    return task


def assert_mesh_result(result):
    assert result['outputs'] == []
    assert set(result['metrics']) <= {'faceDetection','analysisMs','decoderVersion','peakRssBytes'}
    assert result['metrics']['decoderVersion'] == 'cpu-m1'
    assert type(result['metrics']['analysisMs']) is int and result['metrics']['analysisMs'] >= 0
    detection = result['metrics']['faceDetection']
    assert set(detection) == {'version','sourceSha256','modelSha256','detectorModelSha256','width','height',
        'detectorWidth','detectorHeight','truncated','skippedFaces','faces'}
    assert detection['version'] == landmarks.VERSION
    assert detection['modelSha256'] == landmarks.MODEL_SHA256
    assert detection['detectorModelSha256'] == face.MODEL_SHA256
    assert type(detection['truncated']) is bool
    assert type(detection['skippedFaces']) is int
    count = len(detection['faces']) + detection['skippedFaces']
    assert 0 <= count <= 20 and (not detection['truncated'] or count == 20)
    confidences = []
    for i,item in enumerate(detection['faces']):
        assert set(item) == {'id','x','y','width','height','confidence','landmarks','mesh','expression'}
        assert item['id'] == f'face-{i+1}'
        assert len(item['mesh']) == 478 and len(item['landmarks']) == 5
        for point in item['mesh'] + item['landmarks']:
            assert len(point) == 2
            assert all(type(v) in (int,float) and math.isfinite(v) and 0 <= v <= 1 for v in point)
        confidences.append(item['confidence'])
    assert confidences == sorted(confidences,reverse=True)
    return detection


def points(x=.5, y=.5, z=0., n=478):
    return [SimpleNamespace(x=x,y=y,z=z) for _ in range(n)]


class Native:
    def __init__(self, outcomes=None):
        self.outcomes = list(outcomes) if outcomes is not None else None
        self.samples = []
        self.closed = False

    def detect(self, image):
        self.samples.append(image.copy())
        result = self.outcomes.pop(0) if self.outcomes is not None else [points()]
        if isinstance(result,Exception):
            raise result
        return SimpleNamespace(face_landmarks=result, face_blendshapes=[[SimpleNamespace(category_name=name, score=0.1) for name in SCORES]])

    def close(self):
        self.closed = True


@pytest.fixture
def fake_native(monkeypatch):
    native = Native()
    mp = SimpleNamespace(ImageFormat=SimpleNamespace(SRGB='RGB'),Image=lambda **kw:kw['data'])
    monkeypatch.setattr(landmarks,'load_landmarker',lambda:(mp,native))
    monkeypatch.setattr(face,'load_detector',lambda:Detector([row()]))
    return native


def test_contract_original_coordinates_bounded_crops_no_edits(data,monkeypatch,fake_native):
    pixels=np.zeros((1600,2600,3),np.uint8)
    task=task_for(data,pixels)
    original=deepcopy(task); path=data/task['input']['storageKey']
    before=(file_hash(path),path.stat().st_mtime_ns,sorted(data.rglob('*')))
    for method in ('render','encode'):
        monkeypatch.setattr('studio_worker.rendering.'+method,lambda *a,**k:pytest.fail('editing path called'))
    stages=[]
    result=execute_task(task,data,Limits(),lambda s,p:stages.append((s,p)))
    detection=assert_mesh_result(result)
    assert (detection['width'],detection['height']) == (2600,1600)
    assert (detection['detectorWidth'],detection['detectorHeight']) == (1280,787)
    candidate=detection['faces'][0]; box=landmarks.crop_box(candidate,2600,1600)
    assert candidate['mesh'][0] == [(box[0]+box[2])/2/2600,(box[1]+box[3])/2/1600]
    assert all(max(sample.shape[:2])<=512 for sample in fake_native.samples)
    assert fake_native.closed and detection['skippedFaces']==0
    assert before==(file_hash(path),path.stat().st_mtime_ns,sorted(data.rglob('*')))
    assert task==original and [p for _,p in stages]==sorted(p for _,p in stages)


@pytest.mark.parametrize('orientation',[1,2,3,4,5,6,7,8])
def test_exif_dimensions_and_original_mapping(data,fake_native,orientation):
    task=task_for(data,np.full((700,1000,3),80,np.uint8),orientation=orientation)
    detection=assert_mesh_result(execute_task(task,data,Limits()))
    assert (detection['width'],detection['height']) == ((700,1000) if orientation>=5 else (1000,700))


def test_hidden_rgba_is_white_before_yunet_and_mesh(data,monkeypatch,fake_native):
    detector=Detector([row()]); monkeypatch.setattr(face,'load_detector',lambda:detector)
    pixels=np.full((600,800,4),0,np.uint8); pixels[:,:,:3]=[70,180,15]
    detection=assert_mesh_result(execute_task(task_for(data,pixels),data,Limits()))
    assert len(detection['faces'])==1
    assert all(np.all(x==255) for x in detector.samples+fake_native.samples)


@pytest.mark.parametrize('bad',[points(n=477),points(n=479),points(x=True),points(x=float('nan')),
    points(y=float('inf')),points(z=float('nan')),points(x=-.01),points(x=1.01)])
def test_invalid_mesh_is_skipped_without_clipping_or_five_point_substitution(data,fake_native,bad):
    fake_native.outcomes=[[bad]]
    d=assert_mesh_result(execute_task(task_for(data),data,Limits()))
    assert d['faces']==[] and d['skippedFaces']==1


def test_no_mesh_and_multiple_meshes_skip_candidate(data,fake_native):
    for outcome in ([],[points(),points()]):
        fake_native.outcomes=[outcome]
        d=assert_mesh_result(execute_task(task_for(data),data,Limits()))
        assert d['faces']==[] and d['skippedFaces']==1


def test_truncation_and_skipped_faces_keep_descending_confidence_and_renumber(data,monkeypatch,fake_native):
    rows=[row(.02+(i%7)*.14,.02+(i//7)*.3,.08,.12,.999-i*.002) for i in range(21)]
    monkeypatch.setattr(face,'load_detector',lambda:Detector(rows))
    fake_native.outcomes=[[] if i in {0,7} else [points()] for i in range(20)]
    d=assert_mesh_result(execute_task(task_for(data,np.zeros((600,800,3),np.uint8)),data,Limits()))
    assert d['truncated'] and d['skippedFaces']==2 and len(d['faces'])==18


@pytest.mark.parametrize('error,code',[(RuntimeError('private path'),'LANDMARK_INFERENCE_FAILED'),
    (MemoryError(),'MEMORY_BUDGET_EXCEEDED')])
def test_native_error_fails_task_and_closes(data,fake_native,error,code):
    fake_native.outcomes=[error]
    with pytest.raises(WorkerError,match=code): execute_task(task_for(data),data,Limits())
    assert fake_native.closed


def test_cancellation_between_faces_closes_native(data,monkeypatch,fake_native):
    monkeypatch.setattr(face,'load_detector',lambda:Detector([row(),row(.6,.2,.15,.3,.9)]))
    def progress(stage,value):
        if stage=='FACE_LANDMARKS' and value>.6: raise WorkerError('CANCELLED')
    with pytest.raises(WorkerError,match='CANCELLED'): execute_task(task_for(data),data,Limits(),progress)
    assert len(fake_native.samples)==1 and fake_native.closed


def test_source_changed_during_inference_rejected(data,fake_native):
    task=task_for(data); path=data/task['input']['storageKey']
    def progress(stage,value):
        if stage=='VERIFY_SOURCE': path.write_bytes(b'changed')
    with pytest.raises(WorkerError): execute_task(task,data,Limits(),progress)
    assert fake_native.closed


@pytest.mark.parametrize('payload',[{'analysisVersion':landmarks.VERSION,'extra':True},
    {'analysisVersion':True}, {'analysisVersion':'mediapipe-landmarks-v2'},{}])
def test_strict_requests_fail_before_loading(data,monkeypatch,payload):
    task=task_for(data); task['job']['request']=payload
    monkeypatch.setattr(landmarks,'load_landmarker',lambda:pytest.fail('invalid request loaded model'))
    with pytest.raises(WorkerError,match='INVALID_ANALYSIS_REQUEST'): execute_task(task,data,Limits())


def test_model_hash_and_missing_dependency_disable_only_new_capability(tmp_path,monkeypatch):
    monkeypatch.setattr(landmarks,'MODEL_PATH',tmp_path/'missing.task')
    with pytest.raises(WorkerError,match='LANDMARK_MODEL_MISSING'): landmarks._verified_model()
    assert not landmarks.landmarks_available()
    landmarks.MODEL_PATH.write_bytes(b'x'*landmarks.MODEL_BYTES)
    with pytest.raises(WorkerError,match='LANDMARK_MODEL_INVALID'): landmarks._verified_model()
    assert not landmarks.landmarks_available()


def test_dependency_version_pinned(monkeypatch):
    monkeypatch.setattr(landmarks.importlib.metadata,'version',lambda _: '0.10.31')
    with pytest.raises(WorkerError,match='LANDMARK_DEPENDENCY_VERSION_MISMATCH'): landmarks._dependency_version()
    assert not landmarks.landmarks_available()


@pytest.mark.parametrize('relative,expected',[
    ('verification/r10-samples/NHQ202009150002.jpg',1),
    ('verification/r10-samples/NHQ202009150003.jpg',1),
    ('verification/r10-samples/koichi-wakata-portrait_52232657212_o.jpg',1),
    ('verification/r8-model/two-faces.png',2),('verification/r8-model/no-face.png',0)])
def test_real_cpu_models_offline_and_legacy_five_points_unchanged(data,monkeypatch,relative,expected):
    def forbidden(*a,**k): pytest.fail('inference attempted network')
    monkeypatch.setattr(socket,'create_connection',forbidden)
    monkeypatch.setattr(socket.socket,'connect',forbidden)
    monkeypatch.setattr(socket.socket,'connect_ex',forbidden)
    task=task_for(data); path=data/task['input']['storageKey']; path.write_bytes((ROOT/relative).read_bytes()); respec(task,path)
    before=(file_hash(path),path.stat().st_mtime_ns)
    first=assert_mesh_result(execute_task(task,data,Limits()))
    second=assert_mesh_result(execute_task(task,data,Limits()))
    assert first==second and len(first['faces'])==expected and first['skippedFaces']==0
    legacy=deepcopy(task); legacy['job']['request']={'analysisVersion':face.VERSION}
    old=execute_task(legacy,data,Limits())['metrics']['faceDetection']
    assert old['faces']==[{k:v for k,v in f.items() if k not in {'mesh','expression'}} for f in first['faces']]
    assert 'skippedFaces' not in old and 'detectorModelSha256' not in old
    assert before==(file_hash(path),path.stat().st_mtime_ns) and not (data/'tmp').exists()


def test_real_exif6_matches_upright_and_transparent_faces_do_not_exist(data):
    with Image.open(ROOT/'verification/r8-model/astronaut.png') as image: pixels=np.array(image.convert('RGB'))
    upright=assert_mesh_result(execute_task(task_for(data,pixels),data,Limits()))
    oriented=assert_mesh_result(execute_task(task_for(data,np.rot90(pixels,1),orientation=6),data,Limits()))
    assert len(upright['faces'])==1 and oriented['faces']==upright['faces']
    transparent=np.concatenate([pixels,np.zeros((*pixels.shape[:2],1),np.uint8)],axis=2)
    d=assert_mesh_result(execute_task(task_for(data,transparent),data,Limits()))
    assert d['faces']==[] and d['skippedFaces']==0


def test_real_positive_registration_probe():
    assert landmarks.landmarks_available()

