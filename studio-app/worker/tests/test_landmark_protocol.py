"""R11 isolated registration and the established task lease/cancel protocol."""
import sys
import numpy as np
import pytest

from test_landmarks import task_for, assert_mesh_result
from test_protocol import server, settings
from studio_worker import landmarks
from studio_worker.client import APIError
from studio_worker.process import ChildProcess
from studio_worker.supervisor import Supervisor


class SingleThreadChild(ChildProcess):
    def command(self):
        return [sys.executable,'-c',"import os; assert os.environ['OMP_NUM_THREADS']=='1'; "
            "assert os.environ['OPENBLAS_NUM_THREADS']=='1'; assert 'STUDIO_WORKER_TOKEN' not in os.environ; assert os.environ['MPLBACKEND']=='Agg'; assert os.path.isdir(os.environ['MPLCONFIGDIR']); "
            "from studio_worker.child import main; main()"]


class MissingModelChild(ChildProcess):
    def command(self):
        return [sys.executable,'-c',"from pathlib import Path; from studio_worker import landmarks; "
            "landmarks.MODEL_PATH=Path('tests/.missing-r11.task'); "
            "from studio_worker.child import main; main()"]


@pytest.mark.parametrize('detector,mesh',[(False,False),(False,True),(True,False),(True,True)])
def test_registration_requires_same_worker_detector_and_real_mesh_probe(data,monkeypatch,detector,mesh):
    calls=[]
    monkeypatch.setattr('studio_worker.supervisor.face_detection_available',lambda:detector)
    monkeypatch.setattr('studio_worker.supervisor.landmarks_available',lambda:calls.append(True) or mesh)
    with server() as (state,url):
        worker=Supervisor(settings(data,url))
        try: worker.register()
        finally: worker.client.close()
        caps=next(body['capabilities'] for path,body,_ in state.calls if path.endswith('/register'))
        assert ('FACE_DETECT' in caps) is detector
        assert ('FACE_LANDMARKS' in caps) is (detector and mesh)
        assert 'ANALYZE' in caps
        assert bool(calls) is detector


def test_real_child_runs_and_completes_without_outputs(data):
    task=task_for(data,np.zeros((96,96,3),np.uint8))
    with server([task]) as (state,url):
        Supervisor(settings(data,url),child_factory=SingleThreadChild).run(max_jobs=1)
        caps=next(body['capabilities'] for path,body,_ in state.calls if path.endswith('/register'))
        assert {'ANALYZE','FACE_DETECT','FACE_LANDMARKS'}<=set(caps)
        assert len(state.complete_bodies)==1, state.calls
        result=state.complete_bodies[0]; d=assert_mesh_result(result)
        assert d['faces']==[] and d['skippedFaces']==0 and result['metrics']['peakRssBytes']>0
    assert not (data/'tmp').exists()


@pytest.mark.parametrize('behavior',['lost-complete','complete-cancel'])
def test_completion_retry_and_cancel_race(data,behavior):
    with server([task_for(data)]) as (state,url):
        state.behavior=behavior
        Supervisor(settings(data,url)).run(max_jobs=1)
        if behavior=='lost-complete':
            assert len(state.complete_bodies)==2 and state.complete_bodies[0]==state.complete_bodies[1]
        else: assert state.cancelled_after_exit
        for result in state.complete_bodies: assert_mesh_result(result)


@pytest.mark.parametrize('behavior',['cancel','stale','auth','disconnect'])
def test_cancellation_and_lease_loss(data,monkeypatch,behavior):
    monkeypatch.setattr('studio_worker.supervisor.face_detection_available',lambda:True)
    monkeypatch.setattr('studio_worker.supervisor.landmarks_available',lambda:True)
    with server([task_for(data)]) as (state,url):
        state.behavior=behavior
        worker=Supervisor(settings(data,url),child_factory=state.child)
        worker.register(); task=worker.client.post('/jobs/claim',{'workerId':worker.settings.worker_id})
        try:
            if behavior in {'auth','disconnect'}:
                with pytest.raises(APIError): worker.handle(task)
            else: worker.handle(task)
        finally: worker.client.close()
        assert state.children and all(c.process.poll() is not None for c in state.children)
        assert not state.complete_bodies and not any(route.endswith('/fail') for route,_,_ in state.calls)
        assert state.cancelled_after_exit is (behavior=='cancel')


def test_model_removed_after_registration_is_failure(data):
    with server([task_for(data)]) as (state,url):
        Supervisor(settings(data,url),child_factory=MissingModelChild).run(max_jobs=1)
        failures=[body for route,body,_ in state.calls if route.endswith('/fail')]
        assert len(failures)==1 and failures[0]['errorCode']=='LANDMARK_MODEL_MISSING'
        assert not state.complete_bodies


def test_registration_probe_native_crash_and_timeout_fail_closed(monkeypatch):
    import subprocess
    class Child:
        returncode=-1073741819
        def communicate(self,timeout=None): return b'',b''
        def poll(self): return self.returncode
    monkeypatch.setattr(landmarks.subprocess,'Popen',lambda *a,**k:Child())
    monkeypatch.setattr(landmarks,'ProcessGuard',lambda *a:type('Guard',(),{'close':lambda _:None})())
    assert landmarks.landmarks_available() is False
    class TimeoutChild(Child):
        returncode=None
        def communicate(self,timeout=None):
            if self.returncode is None: raise subprocess.TimeoutExpired('probe',timeout)
            return b'',b''
        def kill(self): self.returncode=-9
    child=TimeoutChild()
    monkeypatch.setattr(landmarks.subprocess,'Popen',lambda *a,**k:child)
    assert landmarks.landmarks_available() is False and child.returncode==-9
