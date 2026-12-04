// 2.15.3 起删除改成长按按钮（无确认框）：普通删除按住 950ms，不可恢复的 1800ms。测试里按住按钮中心
export async function hold(page, target, hard = false) {
  const loc = typeof target === "string" ? page.locator(target) : target;
  await loc.scrollIntoViewIfNeeded();
  const b = await loc.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(hard ? 2000 : 1150);
  await page.mouse.up();
  await page.waitForTimeout(400);
}
