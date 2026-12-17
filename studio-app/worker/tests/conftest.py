from copy import deepcopy
import uuid
import numpy as np
from PIL import Image
import pytest
from studio_worker.config import Limits
from studio_worker.recipe import DEFAULTS, PARAMS
from studio_worker.storage import file_hash

@pytest.fixture
def data(tmp_path):
    (tmp_path / "originals").mkdir()
    return tmp_path

@pytest.fixture
def limits():
    return Limits()

def make_task(data, array=None, kind="EXPORT", fmt="PNG", orientation=1, image_format="PNG"):
    array = np.full((6, 8, 3), 100, np.uint8) if array is None else array
    path = data / "originals" / (str(uuid.uuid4()) + (".png" if image_format == "PNG" else ".jpg"))
    image = Image.fromarray(array)
    exif = Image.Exif()
    exif[274] = orientation
    image.save(path, format=image_format, exif=exif)
    photo, job, attempt = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    spec = {"storageKey": "originals/" + path.name, "sha256": file_hash(path), "size": path.stat().st_size,
            "mime": "image/png" if image_format == "PNG" else "image/jpeg", "displayName": "private-photo"}
    recipe = deepcopy(DEFAULTS)
    recipe["source"] = {"photoId": photo, "originalSha256": spec["sha256"], "orientation": orientation}
    recipe["colorNodes"] = [{"id": "color-1", "kind": "BASIC_COLOR", "version": 1, "enabled": True,
                              "params": dict(PARAMS)}]
    request = {"pipelineVersion": "dual-v2"} if kind == "INGEST" else {"recipe": recipe, "maxEdge": 1600,
                                                                   "options": {"format": fmt, "quality": 100}}
    if kind == "ANALYZE":
        request = {"analysisVersion": "cpu-cull-v1"}
    return {"job": {"id": job, "type": kind, "photoId": photo, "revisionId": str(uuid.uuid4()), "request": request},
            "input": spec, "outputPrefix": f"tmp/{job}/{attempt}/", "attemptId": attempt, "leaseToken": str(uuid.uuid4())}

def output_image(data, result, index=0):
    with Image.open(data / result["outputs"][index]["tempKey"]) as image:
        return np.asarray(image).copy()
