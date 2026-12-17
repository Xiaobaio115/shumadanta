import { describe, expect, it } from "vitest";
import { defaultRecipe } from "../src/domain/recipe";
import { detailArtifact, detailBox, detailRecipe } from "../src/domain/detail-region";
import type { Job, PreviewTicket } from "../src/api/types";

const photo = { width: 4000, height: 3000, orientation: 1 };
const point = { x: .5, y: .5 };
const bounds = detailBox(photo, defaultRecipe(), point)!;
const identity = { photoId: 'p1', basisRevisionId: 'r1', draftHash: 'abc' };
const ticket: PreviewTicket = { revisionId: 'r1', renderKey: 'region', jobId: 'j', previewQuality: 'EXACT', draftHash: 'abc' };
const job: Job = { metrics: { detailRegion: bounds }, id: 'j', type: 'PREVIEW', state: 'SUCCEEDED', photoId: 'p1', revisionId: 'r1', progress: 1, stage: '', createdAt: '', updatedAt: '',
  artifacts: [{ id: 'a', role: 'PREVIEW', width: 256, height: 256, mime: 'image/png', sha256: '', size: 10, url: '' }],
  request: { ...identity, maxEdge: 256, renderKey: 'region', previewQuality: 'EXACT', detailRegion: point } };

describe('original output pixels', () => {
  it('centers on the final grid and clamps small images and edges', () => {
    expect(bounds).toEqual({ fullWidth: 4000, fullHeight: 3000, left: 1872, top: 1372, width: 256, height: 256 });
    expect(detailBox({ ...photo, height: 43 }, defaultRecipe(), { x: 1, y: 0 })).toMatchObject({ left: 3744, top: 0, height: 43 });
    expect(detailBox({ ...photo, width: null }, defaultRecipe(), point)).toBeNull();
    expect(detailBox(photo, defaultRecipe(), { x: NaN, y: 0 })).toBeNull();
  });
  it('uses upright stored dimensions, fractional crop, quarter-turn, then 2x', () => {
    const recipe = defaultRecipe();
    recipe.framing.crop = { x: .0001, y: 0, width: .5, height: .5 };
    recipe.framing.rotateQuarterTurns = 1;
    recipe.detail.superResolution.enabled = true;
    expect(detailBox({ width: 4000, height: 3000, orientation: 6 }, recipe, point)).toMatchObject({ fullWidth: 3000, fullHeight: 4002, left: 1372, top: 1873 });
  });
  it('bypasses both noise controls without changing the actual draft or clarity', () => {
    const r = defaultRecipe(); r.detail.denoise = .35; r.detail.clarity = .4;
    r.detail.colorDenoise = { method: 'CHROMA_LOCAL_V1', amount: .8 };
    const before = structuredClone(r), result = detailRecipe(r, true);
    expect(r).toEqual(before); expect(detailRecipe(r, false)).toEqual(before);
    expect(result.detail).toEqual({ ...r.detail, denoise: 0, colorDenoise: { ...r.detail.colorDenoise, amount: 0 } });
  });
  it('requires the exact selected PNG', () => { expect(detailArtifact(identity, ticket, job, point, bounds)).toBe('a'); });
  it.each([{ detailRegion: null }, { detailRegion: { x: .49, y: .5 } }, { renderKey: 'whole' }, { draftHash: 'other' }, { maxEdge: 1600 }, { previewQuality: 'FAST' }, { basisRevisionId: 'old' }])('rejects wrong request %o', patch => {
    expect(detailArtifact(identity, ticket, { ...job, request: { ...job.request, ...patch } }, point, bounds)).toBeNull();
  });
  it.each([{ mime: 'image/jpeg' }, { role: 'EXPORT' }, { width: 255 }, { height: 200 }, { id: '' }])('rejects incompatible output %o', patch => {
    expect(detailArtifact(identity, ticket, { ...job, artifacts: [{ ...job.artifacts[0], ...patch }] }, point, bounds)).toBeNull();
  });
  it('rejects missing or shifted output coordinates', () => {
    expect(detailArtifact(identity, ticket, { ...job, metrics: {} }, point, bounds)).toBeNull();
    expect(detailArtifact(identity, ticket, job, point, { ...bounds, left: 1 })).toBeNull();
  });
  it('ignores another photo or cancelled job', () => {
    expect(detailArtifact(identity, ticket, { ...job, photoId: 'p2' }, point, bounds)).toBeNull();
    expect(detailArtifact(identity, ticket, { ...job, state: 'CANCELLED' }, point, bounds)).toBeNull();
  });
});
