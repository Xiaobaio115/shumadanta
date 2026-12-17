import { describe, expect, it } from "vitest";
import type { LocalRetouch } from "../src/api/types";
import { defaultRecipe, defaultRetouch } from "../src/domain/recipe";
import { sharesProtection, skinFocus, skinRecipe } from "../src/domain/skin-region";
import { detailBox } from "../src/domain/detail-region";

const photo = { width: 1600, height: 1200, orientation: 1 };
const layer = (id = 'person'): LocalRetouch => ({ id, version: 1, enabled: true, kind: 'LOCAL_RETOUCH',
  mask: { kind: 'RADIAL', x1: .2, y1: .3, x2: .6, y2: .7, inverted: false, feather: .1 },
  params: { ...defaultRetouch(), skinRange: { version: 1, enabled: true, sampleX: .375, sampleY: .25, tolerance: .09, softness: .6 } } });

describe('skin sample to final pixel', () => {
  it.each([[0,200,150], [1,749,200], [2,599,749], [3,150,599]])('maps turn %i with all flips', (turns,x,y) => {
    const d = defaultRecipe();
    d.framing.crop = {x:.25, y:.125, width:.5, height:.75};
    d.framing.rotateQuarterTurns = turns as 0|1|2|3;
    for (const flipX of [false,true]) for (const flipY of [false,true]) {
      Object.assign(d.framing, {flipX,flipY});
      const p = skinFocus(photo,d,layer())!, w = turns % 2 ? 900 : 800, h = turns % 2 ? 800 : 900;
      expect(Math.floor(p.x*w)).toBe(flipX ? w-1-x : x);
      expect(Math.floor(p.y*h)).toBe(flipY ? h-1-y : y);
    }
  });
  it('uses upright EXIF dimensions before 2x', () => {
    const d = defaultRecipe(), portrait = {width:1200,height:1600,orientation:6};
    d.detail.superResolution = { enabled:true,scale:2,modelId:'fsrcnn-x2-v1' };
    expect(detailBox(portrait,d,skinFocus(portrait,d,layer())!)).toMatchObject({left:773,top:673});
  });
  it('covers fractional endpoints before mapping', () => {
    const d = defaultRecipe(); d.framing.crop = {x:.2501,y:.1251,width:.5,height:.75};
    expect(skinFocus(photo,d,layer())).toEqual({x:200.5/801,y:150.5/901});
  });
  it('rejects an excluded sample instead of pointing to an unrelated edge', () => {
    const d = defaultRecipe(); d.framing.crop = { x:0,y:0,width:.375,height:1 };
    expect(skinFocus(photo,d,layer())).toBeNull();
  });
  it('maps 100% to the last sample', () => {
    const l = layer(); l.params.skinRange!.sampleX=1;
    expect(skinFocus(photo,defaultRecipe(),l)?.x).toBe(1599.5/1600);
  });
  it('ignores disabled skin range for a brush and skips erasing', () => {
    const l = layer(); l.params.skinRange!.enabled=false;
    l.mask={kind:'BRUSH',version:1,inverted:false,strokes:[]};
    expect(skinFocus(photo,defaultRecipe(),l)).toBeNull();
    l.mask.strokes.push({mode:'ADD',radius:.1,hardness:.5,opacity:1,points:[[.6,.4]]},
      {mode:'ERASE',radius:.1,hardness:.5,opacity:1,points:[[.5,.5]]});
    expect(skinFocus(photo,defaultRecipe(),l)).toEqual({x:960.5/1600,y:480.5/1200});
  });
  it('rejects absent dimensions or invalid coordinates', () => {
    const l=layer();expect(skinFocus({...photo,width:null},defaultRecipe(),l)).toBeNull();
    l.params.skinRange!.sampleY=NaN;expect(skinFocus(photo,defaultRecipe(),l)).toBeNull();
  });
});

describe('single retouch comparison', () => {
  it('leaves the draft, background, second face, detail and mask intact', () => {
    const d=defaultRecipe(); d.localAdjustments=[layer(),layer('other')]; d.detail.denoise=.45;
    d.background={mode:'TRANSPARENT',foregroundMaskId:'person',backgroundBlobId:null};
    const original=structuredClone(d), next=skinRecipe(d,'person',true);
    expect(d).toEqual(original); original.localAdjustments[0]!.enabled=false;
    expect(next).toEqual(original); expect(skinRecipe(d,'person',false)).toEqual(d);
    expect(next.localAdjustments[0]!.mask).not.toBe(d.localAdjustments[0]!.mask);
  });
  it('refuses a missing, ambiguous, or changed target', () => {
    const d=defaultRecipe(); expect(()=>skinRecipe(d,'person',true)).toThrow();
    d.localAdjustments=[layer(),layer()]; expect(()=>skinRecipe(d,'person',true)).toThrow();
    d.localAdjustments=[{...layer(),kind:'LOCAL_EXPOSURE',exposureEv:1}];
    expect(()=>skinRecipe(d,'person',true)).toThrow();
  });
  it('warns only for effective cross-layer protection', () => {
    const d=defaultRecipe(), l=layer(), other=layer('other');
    d.localAdjustments=[l,other];
    l.mask={kind:'PROTECTED_RADIAL',version:1,protection:1,features:[],x1:.1,y1:.1,x2:.8,y2:.8,feather:0,inverted:false};
    expect(sharesProtection(d,l)).toBe(false);
    other.params.sharedProtection={version:1,enabled:true};expect(sharesProtection(d,l)).toBe(true);
    l.mask.inverted=true;expect(sharesProtection(d,l)).toBe(false);
    l.mask.inverted=false; other.params.amount=0; expect(sharesProtection(d,l)).toBe(false);
  });
});
