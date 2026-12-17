import { test, expect, type Page } from '@playwright/test';
import { mockBackend } from './backend.fixture';

// Browser gestures on the actual editor. HTTP responses use the photo fixture.
async function recipe(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('tart:draft:p1') || 'null')?.recipe);
}
async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
}
const shapes = [
  ['RADIAL', '添加椭圆蒙版', '.mask-handle-move'],
  ['BRUSH', '添加画笔蒙版', '[data-testid="brush-overlay"]'],
  ['POLYGON', '添加智能套索选区', '[data-testid="polygon-move"]'],
] as const;
for (const [kind, label, selector] of shapes) {
  test(`R76 ${kind} locate, drag, undo, redo and locate again`, async ({ page }, info) => {
    await page.context().route('**/api/**', route => new URL(route.request().url()).pathname.startsWith('/api/') ? route.abort() : route.fallback());
    await mockBackend(page);
    await page.context().route(url => ['/api/v1/projects/project/albums', '/api/v1/projects/project/background-sources'].includes(url.pathname), route => route.request().method() === 'GET' ? route.fulfill({status:200,json:{data:{items:[]}}}) : route.fallback());
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/#/studio/project?photoId=p1');
    await expect(page.locator('.result-pane img')).toBeVisible();
    await expect.poll(() => page.locator('.result-pane img').evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    await page.getByRole('button', { name: '蒙版与图层', exact: true }).click();
    await page.getByRole('button', { name: label, exact: true }).click();
    const frame = page.getByTestId('mask-image-frame');
    const stage = page.locator('.canvas-stage');
    const tools = page.getByTestId('canvas-mask-tools');
    const locate = tools.getByTestId('locate-mask');
    await expect(frame).toBeVisible();
    if (kind === 'RADIAL') await tools.getByRole('button', { name: '重画范围' }).click();
    if (kind === 'POLYGON') await page.getByLabel('套索吸附强度数值', {exact: true}).fill('0');
    const full = (await frame.boundingBox())!;
    const x = full.x + full.width * .65, y = full.y + full.height * .2;
    const w = full.width * .14, h = full.height * .12;
    if (kind === 'POLYGON') {
      for (const [a, b] of [[x, y], [x+w, y], [x+w, y+h], [x, y+h]] as const) await page.mouse.click(a, b);
      await stage.focus();
      await page.keyboard.press('Enter');
    } else await drag(page, x, y, w, h);
    await expect(locate).toBeEnabled();
    await expect.poll(async () => {
      const m = (await recipe(page))?.localAdjustments[0]?.mask;
      return m?.kind === kind && (kind === 'BRUSH' ? m.strokes.length === 1 : kind === 'POLYGON' ? m.points.length >= 3 : m.x1 > .6);
    }).toBe(true);
    const before = await recipe(page);
    const capture = async (step: string) => {
      if (process.env.R76_CAPTURE === '1') await page.screenshot({ path: info.outputPath(step + '.png') });
    };
    await capture('fit');
    await locate.click();
    await expect(stage).toBeFocused();
    await expect.poll(async () => (await frame.boundingBox())!.width).toBeGreaterThan(full.width * 2);
    await tools.getByRole('button', {name: kind === 'BRUSH' ? '画布移动画笔蒙版' : '移动 / 缩放', exact: true}).click();
    const handle = frame.locator(selector);
    await expect(handle).toBeVisible();
    await capture('focused');
    const target = (await (kind === 'BRUSH' ? stage : handle).boundingBox())!;
    const image = (await frame.boundingBox())!;
    await drag(page, target.x + target.width/2, target.y + target.height/2, 36, 24);
    const point = (r: typeof before) => {
      const mask = r.localAdjustments[0].mask;
      return kind === 'BRUSH' ? mask.strokes[0].points[0] : kind === 'POLYGON' ? mask.points[0] : [mask.x1, mask.y1];
    };
    await expect.poll(async () => point(await recipe(page))).not.toEqual(point(before));
    const moved = await recipe(page);
    const [a,b] = point(before), [c,d] = point(moved);
    expect(Math.abs((c-a)*image.width - 36)).toBeLessThan(2);
    expect(Math.abs((d-b)*image.height - 24)).toBeLessThan(2);
    await capture('moved');
    await page.getByLabel('撤销草稿操作', {exact:true}).click();
    await expect.poll(() => recipe(page)).toEqual(before);
    await page.getByLabel('重做草稿操作', {exact:true}).click();
    await expect.poll(() => recipe(page)).toEqual(moved);
    await locate.click();
    await expect(stage).toBeFocused();
    const centered = (await frame.boundingBox())!;
    expect(Math.abs(centered.x - image.x + 36)).toBeLessThan(kind === 'BRUSH' ? 10 : 2);
    expect(Math.abs(centered.y - image.y + 24)).toBeLessThan(kind === 'BRUSH' ? 10 : 2);
    await page.keyboard.press('0');
    await expect.poll(async () => Math.abs((await frame.boundingBox())!.width - full.width)).toBeLessThan(2);
    expect(await recipe(page)).toEqual(moved);
  });
}

