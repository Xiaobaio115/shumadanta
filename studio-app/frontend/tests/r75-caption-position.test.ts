import { describe, expect, it } from 'vitest';
import type { LocalRetouch } from '../src/api/types';
import { defaultRecipe, defaultRetouch } from '../src/domain/recipe';
import { createOverlay } from '../src/domain/creative';
import { initialCaptionPosition } from '../src/domain/caption-position';

const photo = { width: 2000, height: 1336, orientation: 1 };
const face = (x1=.42, y1=.37, x2=.66, y2=.82): LocalRetouch => ({
  id: 'p', version: 1, enabled: true, kind: 'LOCAL_RETOUCH', params: defaultRetouch(),
  mask: { kind:'PROTECTED_RADIAL', version:1, x1,y1,x2,y2,inverted:false,feather:.5,protection:1,features:[] }
});
function portrait(...layers: LocalRetouch[]) {
  const r = defaultRecipe();r.localAdjustments = layers;return r;
}
describe('Easy caption placement uses existing portrait masks', () => {
  it('keeps the title clear of the eyes in the trial portrait', () => {
    const r=portrait(face()), old=JSON.stringify(r), layer=createOverlay();
    const p=initialCaptionPosition(photo,r,layer)!;
    expect(p.x).toBeCloseTo(.1602);expect(p.y).toBeCloseTo(.86);
    expect(JSON.stringify(r)).toBe(old);expect(layer).toMatchObject({x:.5,y:.5});
  });
  it('checks all faces and leaves existing text in place', () => {
    const r=portrait(face(),face(0,.68,.33,1));
    expect(initialCaptionPosition(photo,r,createOverlay())!.x).toBeGreaterThan(.7);
    const label={...createOverlay(),x:.84,y:.86,rotation:35};r.overlays.push(label);
    expect(initialCaptionPosition(photo,r,createOverlay())!.y).toBeLessThan(.3);
    expect(r.overlays[0]).toEqual(label);
  });
  it('keeps default for off-centre faces and ignores disabled, inverted or missing masks', () => {
    expect(initialCaptionPosition(photo,portrait(face(0,0,.2,.2)),createOverlay())).toEqual({x:.5,y:.5});
    const hidden=face(),inverse=face();hidden.enabled=false;inverse.mask.inverted=true;
    for(const r of [portrait(),portrait(hidden),portrait(inverse)]) expect(initialCaptionPosition(photo,r,createOverlay())).toBeNull();
    expect(initialCaptionPosition(photo,portrait(face()),createOverlay('STAR'))).toBeNull();
    expect(initialCaptionPosition({...photo,width:null},portrait(face()),createOverlay())).toBeNull();
  });
  it('ignores a face completely outside the crop', () => {
    const r=portrait(face());r.framing.crop={x:0,y:0,width:.3,height:1};
    expect(initialCaptionPosition(photo,r,createOverlay())).toBeNull();
  });
  it.each([0,1,2,3])('maps rotated crop and flips in upright EXIF space, turn %i', turns => {
    for(const flipX of [true,false])for(const flipY of [true,false]) {
      const r=portrait(face(.65,.65,.85,.85));
      r.framing={crop:{x:.5,y:.5,width:.5,height:.5},rotateQuarterTurns:turns,flipX,flipY};
      const p=initialCaptionPosition({width:1336,height:2000,orientation:6},r,createOverlay())!;
      expect(p.x).toBeCloseTo(turns%2?.1602:.21);expect(p.y).toBeGreaterThan(.8);
    }
  });
  it('moves to the other corner when flipping a second face horizontally',()=>{
    const r=portrait(face(),face(.7,.7,1,1));
    expect(initialCaptionPosition(photo,r,createOverlay())!.x).toBeLessThan(.3);
    r.framing.flipX=true;expect(initialCaptionPosition(photo,r,createOverlay())!.x).toBeGreaterThan(.7);
  });
});
