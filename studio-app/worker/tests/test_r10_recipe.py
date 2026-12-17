from copy import deepcopy
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path
import pytest
from conftest import make_task
from r10_oracle import config, node
from r9_oracle import layer as other_layer
from studio_worker.errors import WorkerError
from studio_worker.recipe import validate_recipe


def recipe(data):
    task = make_task(data)
    r = task['job']['request']['recipe']
    r['localAdjustments'] = [node()]
    return r


def validate(r):
    return validate_recipe(r,r['source']['photoId'],r['source']['originalSha256'])


def test_valid_preserved_deep_copy_and_absent_not_inserted(data):
    r = recipe(data)
    for changes in ({},dict(enabled=False),dict(sampleX=0,sampleY=1,tolerance=.01,softness=.05),
                    dict(sampleX=1,sampleY=0,tolerance=.3,softness=1)):
        r['localAdjustments'][0]['params']['skinRange'] = config(**changes)
        saved = deepcopy(r)
        out = validate(r)
        assert out == saved and r == saved
        out['localAdjustments'][0]['params']['skinRange']['sampleX'] = .765
        assert r == saved
    del r['localAdjustments'][0]['params']['skinRange']
    assert 'skinRange' not in validate(r)['localAdjustments'][0]['params']


@pytest.mark.parametrize('field',list(config()))
def test_missing_required_fields_even_when_disabled(data,field):
    for state in ('active','range-disabled','layer-disabled','amount-zero'):
        r = recipe(data)
        layer = r['localAdjustments'][0]
        if state == 'range-disabled': layer['params']['skinRange']['enabled'] = False
        if state == 'layer-disabled': layer['enabled'] = False
        if state == 'amount-zero': layer['params']['amount'] = 0
        del layer['params']['skinRange'][field]
        with pytest.raises(WorkerError): validate(r)


@pytest.mark.parametrize('field,bad',[
    ('version',[True,False,1.,'1',0,2,None]),('enabled',[0,1,'true',None,[],{}]),
    ('sampleX',[-.001,1.001]),('sampleY',[-.001,1.001]),
    ('tolerance',[0,.0099,.3001]),('softness',[0,.0499,1.001])])
def test_strict_field_types_and_bounds(data,field,bad):
    if field not in ('version','enabled'):
        bad += [True,False,'0.1',None,[],{},float('nan'),float('inf'),-float('inf')]
    for value in bad:
        r = recipe(data)
        r['localAdjustments'][0]['params']['skinRange'][field] = value
        with pytest.raises(WorkerError): validate(r)


def test_null_nonobject_unknown_and_missing_original_fields(data):
    for value in [None,False,[],0,'sample',config(unknown=1),config(samplex=.2)]:
        r = recipe(data)
        r['localAdjustments'][0]['params']['skinRange'] = value
        with pytest.raises(WorkerError): validate(r)
    for key in ('amount','radius','detailProtection'):
        r = recipe(data)
        del r['localAdjustments'][0]['params'][key]
        with pytest.raises(WorkerError): validate(r)


@pytest.mark.parametrize('kind',['LOCAL_COLOR','LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL','LOCAL_EXPOSURE'])
def test_only_local_retouch_accepts_range(data,kind):
    r = recipe(data)
    n = other_layer(kind)
    if kind == 'LOCAL_EXPOSURE': n['skinRange'] = config()
    else: n['params']['skinRange'] = config()
    r['localAdjustments'] = [n]
    with pytest.raises(WorkerError): validate(r)


def test_legacy_validator_identical_outputs_and_strict_rejections(data):
    path = Path(__file__).resolve().parents[1]/'verification/r10/legacy-recipe.py.txt'
    loader = SourceFileLoader('studio_worker._r10_old_recipe',str(path))
    old = module_from_spec(spec_from_loader(loader.name,loader))
    loader.exec_module(old)
    r = recipe(data)
    del r['localAdjustments'][0]['params']['skinRange']
    for enabled in (True,False):
        r['localAdjustments'][0]['enabled'] = enabled
        assert validate(r) == old.validate_recipe(r,r['source']['photoId'],r['source']['originalSha256'])
    for invalid in (None,True,'1',float('nan')):
        for p in ('amount','radius','detailProtection'):
            bad = deepcopy(r)
            bad['localAdjustments'][0]['params'][p] = invalid
            with pytest.raises(WorkerError): validate(bad)
            with pytest.raises(WorkerError): old.validate_recipe(bad,r['source']['photoId'],r['source']['originalSha256'])


def test_eight_layer_budget_unchanged(data):
    r = recipe(data)
    r['localAdjustments'] = [node(id=f'r{i}') for i in range(8)]
    assert len(validate(r)['localAdjustments']) == 8
    r['localAdjustments'].append(node(id='overflow'))
    with pytest.raises(WorkerError): validate(r)
