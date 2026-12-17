from types import SimpleNamespace
import pytest
from studio_worker.expression import extract_expression, SCORES, VERSION
from studio_worker.errors import WorkerError

def result():
    return SimpleNamespace(face_blendshapes=[[SimpleNamespace(category_name=name, score=.1) for name in SCORES]])

def test_exact_versioned_subset_no_probability_claim():
    value=result(); value.face_blendshapes[0].append(SimpleNamespace(category_name='_neutral',score=.7))
    actual=extract_expression(value)
    assert actual=={'version':VERSION,'scores':{name:.1 for name in SCORES}}

@pytest.mark.parametrize('value',[None, [], [[],[]]])
def test_missing_groups_fail(value):
    with pytest.raises(WorkerError,match='LANDMARK_EXPRESSION_INVALID'):
        extract_expression(SimpleNamespace(face_blendshapes=value))

@pytest.mark.parametrize('bad',[True,'0.2',-0.1,1.1,float('nan'),float('inf'),None])
def test_invalid_coefficients_fail(bad):
    value=result();value.face_blendshapes[0][0].score=bad
    with pytest.raises(WorkerError,match='LANDMARK_EXPRESSION_INVALID'):extract_expression(value)

@pytest.mark.parametrize('mode',['missing','duplicate','empty-name'])
def test_incomplete_ambiguous_fail(mode):
    value=result();group=value.face_blendshapes[0]
    if mode=='missing':group.pop()
    elif mode=='duplicate':group.append(group[0])
    else:group[0].category_name=None
    with pytest.raises(WorkerError,match='LANDMARK_EXPRESSION_INVALID'):extract_expression(value)
