"""Versioned, bounded blendshape signals from the fixed MediaPipe bundle.
These coefficients are neither class probabilities nor emotion labels.
"""
import math
from .errors import WorkerError

VERSION = 'mediapipe-expression-v1'
SCORES = ('eyeBlinkLeft', 'eyeBlinkRight', 'eyeWideLeft', 'eyeWideRight',
          'mouthSmileLeft', 'mouthSmileRight', 'jawOpen')

def extract_expression(result):
    groups = getattr(result, 'face_blendshapes', None)
    if not isinstance(groups, (list, tuple)) or len(groups) != 1:
        raise WorkerError('LANDMARK_EXPRESSION_INVALID')
    scores = {}
    seen = set()
    for category in groups[0]:
        name = getattr(category, 'category_name', None)
        score = getattr(category, 'score', None)
        if not isinstance(name, str) or name in seen:
            raise WorkerError('LANDMARK_EXPRESSION_INVALID')
        seen.add(name)
        if name in SCORES:
            if type(score) not in (int, float) or not math.isfinite(score) or not 0 <= score <= 1:
                raise WorkerError('LANDMARK_EXPRESSION_INVALID')
            scores[name] = float(score)
    if set(scores) != set(SCORES):
        raise WorkerError('LANDMARK_EXPRESSION_INVALID')
    return {'version': VERSION, 'scores': {name: scores[name] for name in SCORES}}
