var booted = false;
var bootTimer = 0;
var appReadyHandler = null;
var bootGeneration = 0;

function cancelPendingBoot() {
  clearTimeout(bootTimer);
  bootTimer = 0;
  if (appReadyHandler) {
    const { source, event, handler } = appReadyHandler;
    appReadyHandler = null;
    source.removeListener?.(event, handler);
  }
}
function boot(generation) {
  if (generation !== bootGeneration || booted) return;
  cancelPendingBoot();
  booted = true;
  start(generation).catch((e) => {
    if (generation !== bootGeneration) return;
    booted = false;
    console.error("[焦香鸡翅] 启动失败", e);
    globalThis.toastr?.error?.("焦香鸡翅启动失败：" + e.message);
  });
}
// 激活钩子只安排启动，不能让酒馆等待自己的 APP_READY。
export function onActivate() {
  if (booted || bootTimer || appReadyHandler) return;
  const c = globalThis.SillyTavern?.getContext?.();
  const event = (c?.eventTypes || c?.event_types)?.APP_READY;
  const loading = document.getElementById("preloader") || document.querySelector("#loader:not([hidden])");
  const generation = ++bootGeneration;
  const handler = () => boot(generation);
  if (event && loading && c.eventSource?.on) {
    appReadyHandler = { source: c.eventSource, event, handler };
    bootTimer = setTimeout(handler, 15000);
    c.eventSource.on(event, handler);
  } else {
    bootTimer = setTimeout(handler, c ? 0 : 3000);
  }
}
export function onEnable() {
  if (!booted) onActivate();
}
export function onDisable() {
  bootGeneration++;
  booted = false;
  cancelPendingBoot();
  globalThis.__presetAtelier?.destroy?.();
}
// 旧酒馆和脚本版没有生命周期钩子。
onActivate();
