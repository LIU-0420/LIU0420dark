const tasks = [
  { name: "夜间园区道路监控", type: "低照度", state: "待增强", progress: 42 },
  { name: "雨雾道路摄像头", type: "恶劣气候", state: "处理中", progress: 68 },
  { name: "低清航拍目标帧", type: "模糊低分辨", state: "已完成", progress: 100 },
  { name: "透波辅助显示样例", type: "透波辅助", state: "待融合", progress: 35 },
];

const samples = [
  {
    name: "夜间街景",
    path: "./assets/street-night.jpg",
    source: "https://commons.wikimedia.org/wiki/File:Street_night.jpg",
  },
  {
    name: "城市暗光",
    path: "./assets/city-street-night.jpg",
    source: "https://commons.wikimedia.org/wiki/File:City_street_at_night_(1).jpg",
  },
  {
    name: "低光夜景",
    path: "./assets/unsplash-city-night.jpg",
    source: "https://images.unsplash.com/photo-1519608487953-e999c86e7455",
  },
];

const presets = {
  低照度: { brightness: 70, denoise: 44, sharpness: 48, fusion: 58 },
  恶劣气候: { brightness: 58, denoise: 72, sharpness: 36, fusion: 54 },
  模糊低分辨: { brightness: 46, denoise: 50, sharpness: 80, fusion: 48 },
  透波辅助: { brightness: 52, denoise: 46, sharpness: 58, fusion: 82 },
};

const roleRules = {
  管理员: { operate: true, save: true, export: true, admin: true },
  算法工程师: { operate: true, save: true, export: true, admin: false },
  演示访客: { operate: false, save: false, export: false, admin: false },
};

const storageKeys = {
  logs: "lowlight-ui-logs",
  savedResult: "lowlight-ui-saved-result",
};

let activeTask = 0;
let activeMode = "低照度";
let activeSample = 0;
let currentImage = null;
let lastSourceData = null;
let lastResultData = null;
let lastRunReport = null;
let currentSource = samples[0];
let imageReady = false;
let currentRole = "管理员";
const activeErrors = new Map();

const taskList = document.querySelector("#taskList");
const logs = document.querySelector("#logs");
const sourceCanvas = document.querySelector("#sourceCanvas");
const resultCanvas = document.querySelector("#resultCanvas");
const activeTaskTitle = document.querySelector("#activeTaskTitle");
const activeTaskMeta = document.querySelector("#activeTaskMeta");
const presetName = document.querySelector("#presetName");
const latency = document.querySelector("#latency");
const queueCount = document.querySelector("#queueCount");
const resultQuality = document.querySelector("#resultQuality");
const sourceQuality = document.querySelector("#sourceQuality");
const runButton = document.querySelector("#runButton");
let algorithmNote = document.querySelector("#algorithmNote");
const roleSelect = document.querySelector("#roleSelect");
const errorCount = document.querySelector("#errorCount");
const sampleStrip = document.querySelector("#sampleStrip");

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function renderTasks() {
  taskList.innerHTML = tasks
    .map(
      (task, index) => `
        <button class="task-item ${index === activeTask ? "active" : ""}" data-task="${index}">
          <strong>${task.name}</strong>
          <span><em>${task.type}</em><em>${task.state} · ${task.progress}%</em></span>
        </button>
      `,
    )
    .join("");
}

function renderSamples() {
  sampleStrip.innerHTML =
    samples
      .map(
        (sample, index) => `
          <div class="source-card ${index === activeSample ? "active" : ""}">
            <button class="source-main" type="button" data-sample="${index}">
              <span>样例 ${index + 1}</span>
              <strong>${sample.name}</strong>
            </button>
            <button class="edit-sample" type="button" title="修改样例名称" data-edit-sample="${index}">✎</button>
            <button class="delete-sample" type="button" title="删除样例" data-delete-sample="${index}">×</button>
          </div>
        `,
      )
      .join("") +
    `
      <div class="algorithm-note" id="algorithmNote">
        <span>多源融合</span>
        <strong>暗光增强 / 天气修正 / 细节锐化</strong>
      </div>
    `;
  algorithmNote = document.querySelector("#algorithmNote");
}

function readStoredLogs() {
  try {
    return JSON.parse(localStorage.getItem(storageKeys.logs) || "[]");
  } catch {
    return [];
  }
}

function writeStoredLogs(items) {
  localStorage.setItem(storageKeys.logs, JSON.stringify(items.slice(0, 80)));
}

function renderLogItem(item) {
  const row = document.createElement("div");
  const time = document.createElement("span");
  const text = document.createElement("strong");
  row.className = "log";
  time.textContent = item.time;
  text.textContent = item.message;
  row.append(time, text);
  logs.prepend(row);
}

function addLog(message) {
  const time = new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const item = { time, message };
  renderLogItem(item);
  writeStoredLogs([item, ...readStoredLogs()]);
}

function syncErrorCount() {
  errorCount.textContent = activeErrors.size;
}

function raiseError(key, message) {
  const isNewError = !activeErrors.has(key);
  activeErrors.set(key, message);
  syncErrorCount();
  if (isNewError) addLog(`异常：${message}`);
  showToast(message);
}

function clearError(key) {
  if (!activeErrors.has(key)) return;
  activeErrors.delete(key);
  syncErrorCount();
}

function clearErrors(...keys) {
  keys.forEach(clearError);
}

function restoreLogs() {
  logs.innerHTML = "";
  readStoredLogs()
    .slice()
    .reverse()
    .forEach(renderLogItem);
}

function updateMeta(status) {
  const sourceText = currentSource?.name || "本地影像";
  const sourceHref = currentSource?.source || "#";
  activeTaskMeta.innerHTML = `${activeMode} · ${status} · <a id="sourceLink" href="${sourceHref}" target="_blank" rel="noreferrer">${sourceText}</a>`;
}

function readParams() {
  return [...document.querySelectorAll("[data-param]")].reduce((acc, input) => {
    acc[input.dataset.param] = Number(input.value);
    return acc;
  }, {});
}

function drawImageToCanvas(canvas, image) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  const x = (canvas.width - width) / 2;
  const y = (canvas.height - height) / 2;

  ctx.fillStyle = "#050606";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, x, y, width, height);
  lastSourceData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  updateSourceMetric(lastSourceData);
}

function clearCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#050606";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

function setRunReady(ready) {
  imageReady = ready;
  runButton.disabled = !ready || !can("operate");
  runButton.textContent = ready ? "▶" : "…";
  runButton.title = ready ? "运行增强" : "影像加载中";
}

function computeStats(imageData) {
  const data = imageData.data;
  let sum = 0;
  let min = 255;
  let max = 0;

  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    sum += lum;
    min = Math.min(min, lum);
    max = Math.max(max, lum);
  }

  return {
    avg: sum / (data.length / 4),
    min,
    max,
  };
}

function boxBlur(buffer, width, height) {
  const blurred = new Uint8ClampedArray(buffer.length);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;

      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const sx = clamp(x + dx, 0, width - 1);
          const sy = clamp(y + dy, 0, height - 1);
          const index = (sy * width + sx) * 4;
          r += buffer[index];
          g += buffer[index + 1];
          b += buffer[index + 2];
          count += 1;
        }
      }

      const index = (y * width + x) * 4;
      blurred[index] = r / count;
      blurred[index + 1] = g / count;
      blurred[index + 2] = b / count;
      blurred[index + 3] = buffer[index + 3];
    }
  }

  return blurred;
}

function enhanceImage(imageData, params) {
  const stats = computeStats(imageData);
  const { width, height } = imageData;
  const source = imageData.data;
  const firstPass = new Uint8ClampedArray(source.length);
  const avgLevel = stats.avg / 255;
  const autoExposure = clamp(0.48 - avgLevel, 0.06, 0.42);
  const exposure = 1 + params.brightness / 72 + autoExposure * 2.1;
  const gamma = clamp(1 - params.brightness / 260, 0.56, 0.92);
  const contrast = 1 + params.brightness / 280;
  const saturation = 1 + params.fusion / 420;

  for (let i = 0; i < source.length; i += 4) {
    let r = Math.pow(clamp((source[i] / 255) * exposure, 0, 1), gamma) * 255;
    let g = Math.pow(clamp((source[i + 1] / 255) * exposure, 0, 1), gamma) * 255;
    let b = Math.pow(clamp((source[i + 2] / 255) * exposure, 0, 1), gamma) * 255;

    r = (r - 128) * contrast + 128;
    g = (g - 128) * contrast + 128;
    b = (b - 128) * contrast + 128;

    const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    firstPass[i] = clamp(gray + (r - gray) * saturation, 0, 255);
    firstPass[i + 1] = clamp(gray + (g - gray) * saturation, 0, 255);
    firstPass[i + 2] = clamp(gray + (b - gray) * saturation, 0, 255);
    firstPass[i + 3] = source[i + 3];
  }

  const blur = boxBlur(firstPass, width, height);
  const denoiseMix = params.denoise / 240;
  const sharpenAmount = params.sharpness / 115;
  const output = new ImageData(width, height);

  for (let i = 0; i < firstPass.length; i += 4) {
    const r = firstPass[i] * (1 - denoiseMix) + blur[i] * denoiseMix;
    const g = firstPass[i + 1] * (1 - denoiseMix) + blur[i + 1] * denoiseMix;
    const b = firstPass[i + 2] * (1 - denoiseMix) + blur[i + 2] * denoiseMix;

    output.data[i] = clamp(r + (r - blur[i]) * sharpenAmount, 0, 255);
    output.data[i + 1] = clamp(g + (g - blur[i + 1]) * sharpenAmount, 0, 255);
    output.data[i + 2] = clamp(b + (b - blur[i + 2]) * sharpenAmount, 0, 255);
    output.data[i + 3] = firstPass[i + 3];
  }

  return {
    imageData: output,
    sourceStats: stats,
    resultStats: computeStats(output),
  };
}

function weatherCorrectImage(imageData, params) {
  const output = enhanceImage(imageData, {
    ...params,
    brightness: Math.max(38, params.brightness - 10),
    denoise: Math.min(100, params.denoise + 22),
    sharpness: Math.max(20, params.sharpness - 12),
    fusion: params.fusion,
  }).imageData;
  const data = output.data;

  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    data[i] = clamp(gray + (data[i] - gray) * 1.08, 0, 255);
    data[i + 1] = clamp(gray + (data[i + 1] - gray) * 1.12, 0, 255);
    data[i + 2] = clamp(gray + (data[i + 2] - gray) * 1.02, 0, 255);
  }

  return output;
}

function detailRecoverImage(imageData, params) {
  const base = enhanceImage(imageData, {
    ...params,
    brightness: Math.max(30, params.brightness - 18),
    denoise: Math.max(20, params.denoise - 12),
    sharpness: Math.min(100, params.sharpness + 24),
  }).imageData;
  const blur = boxBlur(base.data, base.width, base.height);

  for (let i = 0; i < base.data.length; i += 4) {
    base.data[i] = clamp(base.data[i] + (base.data[i] - blur[i]) * 0.45, 0, 255);
    base.data[i + 1] = clamp(base.data[i + 1] + (base.data[i + 1] - blur[i + 1]) * 0.45, 0, 255);
    base.data[i + 2] = clamp(base.data[i + 2] + (base.data[i + 2] - blur[i + 2]) * 0.45, 0, 255);
  }

  return base;
}

// 后续接甲方模型时，优先替换这个入口；UI 其他部分不需要动。
function runAlgorithmModules(imageData, params) {
  const lowlight = enhanceImage(imageData, params).imageData;
  const weather = weatherCorrectImage(imageData, params);
  const detail = detailRecoverImage(imageData, params);
  return { lowlight, weather, detail };
}

function blendImages(modules, params) {
  const output = new ImageData(modules.lowlight.width, modules.lowlight.height);
  const fusion = params.fusion / 100;
  const weights = {
    lowlight: 0.48 + fusion * 0.22,
    weather: 0.32 - fusion * 0.08,
    detail: 0.2 + fusion * 0.06,
  };
  const total = weights.lowlight + weights.weather + weights.detail;

  for (let i = 0; i < output.data.length; i += 4) {
    output.data[i] =
      (modules.lowlight.data[i] * weights.lowlight +
        modules.weather.data[i] * weights.weather +
        modules.detail.data[i] * weights.detail) /
      total;
    output.data[i + 1] =
      (modules.lowlight.data[i + 1] * weights.lowlight +
        modules.weather.data[i + 1] * weights.weather +
        modules.detail.data[i + 1] * weights.detail) /
      total;
    output.data[i + 2] =
      (modules.lowlight.data[i + 2] * weights.lowlight +
        modules.weather.data[i + 2] * weights.weather +
        modules.detail.data[i + 2] * weights.detail) /
      total;
    output.data[i + 3] = modules.lowlight.data[i + 3];
  }

  return output;
}

function processImage(imageData, params, useFusion = true) {
  const sourceStats = computeStats(imageData);
  const modules = runAlgorithmModules(imageData, params);
  const imageDataResult = useFusion ? blendImages(modules, params) : modules.lowlight;

  return {
    imageData: imageDataResult,
    sourceStats,
    resultStats: computeStats(imageDataResult),
    modules,
  };
}

function updateSourceMetric(imageData) {
  const stats = computeStats(imageData);
  sourceQuality.textContent = `平均亮度 ${Math.round(stats.avg)}`;
}

function updateResultMetric(sourceStats, resultStats) {
  const gain = ((resultStats.avg - sourceStats.avg) / Math.max(1, sourceStats.avg)) * 100;
  resultQuality.textContent = `亮度提升 ${Math.round(gain)}%`;
}

function runEnhancement() {
  if (!can("operate")) {
    deny("演示访客只能查看和切换样例");
    return;
  }

  if (!lastSourceData && currentImage?.complete && currentImage.naturalWidth > 0) {
    drawImageToCanvas(sourceCanvas, currentImage);
  }

  if (!lastSourceData) {
    raiseError("noImage", "未检测到可处理影像，正在重新载入默认样例");
    setActiveSample(activeSample);
    return;
  }

  const start = performance.now();
  const params = readParams();
  const result = processImage(lastSourceData, params, true);
  resultCanvas.getContext("2d").putImageData(result.imageData, 0, 0);
  const cost = Math.max(1, Math.round(performance.now() - start));
  lastResultData = result.imageData;
  lastRunReport = buildReport(result, params, cost);
  clearErrors("noImage", "imageLoad", "needResult");

  tasks[activeTask].state = "已完成";
  tasks[activeTask].progress = 100;
  renderTasks();
  updateResultMetric(result.sourceStats, result.resultStats);
  latency.textContent = `${cost} ms`;
  queueCount.textContent = Math.max(0, Number(queueCount.textContent) - 1);
  algorithmNote.querySelector("strong").textContent = "暗光增强 / 天气修正 / 细节锐化 已融合";
  updateMeta("已完成");
  addLog(`完成增强：${tasks[activeTask].name}，耗时 ${cost} ms`);
  showToast("真实图片增强完成，可对比查看结果");
}

function applyPreset(mode) {
  if (!can("operate")) {
    deny("当前角色不能修改场景参数");
    return;
  }

  activeMode = mode;
  const preset = presets[mode];
  Object.entries(preset).forEach(([name, value]) => {
    document.querySelector(`[data-param="${name}"]`).value = value;
  });
  presetName.textContent = `${mode}预设`;
  document.querySelectorAll(".mode").forEach((item) => {
    item.classList.toggle("active", item.dataset.mode === mode);
  });
  addLog(`切换场景：${mode}`);
  runEnhancement();
}

function setActiveTask(index) {
  activeTask = index;
  const task = tasks[index];
  activeTaskTitle.textContent = task.name;
  renderTasks();
  applyPreset(task.type);
}

function setActiveSample(index) {
  if (!samples[index]) {
    clearSampleView();
    return;
  }

  activeSample = index;
  const sample = samples[index];
  currentSource = sample;
  const image = new Image();
  setRunReady(false);
  lastSourceData = null;
  lastResultData = null;
  lastRunReport = null;
  clearCanvas(sourceCanvas);
  clearCanvas(resultCanvas);
  sourceQuality.textContent = "未载入";
  resultQuality.textContent = "未生成";
  image.onload = () => {
    currentImage = image;
    drawImageToCanvas(sourceCanvas, image);
    drawImageToCanvas(resultCanvas, image);
    setRunReady(true);
    clearErrors("noImage", "imageLoad");
    updateMeta("待增强");
    addLog(`载入测试图：${sample.name}`);
    if (can("operate")) runEnhancement();
  };
  image.onerror = () => {
    currentImage = null;
    setRunReady(false);
    raiseError("imageLoad", `测试图载入失败：${sample.path}`);
  };
  image.src = sample.dataUrl || `${sample.path}?t=${Date.now()}`;
  renderSamples();
}

function clearSampleView() {
  activeSample = -1;
  currentImage = null;
  currentSource = null;
  lastSourceData = null;
  lastResultData = null;
  lastRunReport = null;
  setRunReady(false);
  clearCanvas(sourceCanvas);
  clearCanvas(resultCanvas);
  sourceQuality.textContent = "未载入";
  resultQuality.textContent = "未生成";
  activeTaskMeta.textContent = `${activeMode} · 无样例`;
  renderSamples();
}

function deleteSample(index) {
  if (!samples[index]) return;
  const [removed] = samples.splice(index, 1);
  addLog(`删除样例：${removed.name}`);

  if (samples.length === 0) {
    clearSampleView();
    raiseError("imageLoad", "没有可用样例，请通过加号接入本地影像");
    return;
  }

  const nextIndex = index <= activeSample ? Math.max(0, activeSample - 1) : activeSample;
  setActiveSample(Math.min(nextIndex, samples.length - 1));
}

function renameSample(index) {
  const sample = samples[index];
  if (!sample) return;

  const nextName = prompt("请输入新的样例名称", sample.name);
  if (!nextName) return;

  const trimmedName = nextName.trim();
  if (!trimmedName || trimmedName === sample.name) return;

  const oldName = sample.name;
  sample.name = trimmedName;
  renderSamples();
  if (index === activeSample) {
    currentSource = sample;
    updateMeta(imageReady ? "已完成" : "待增强");
  }
  addLog(`修改样例名称：${oldName} -> ${trimmedName}`);
}

function loadLocalFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const localSample = {
      name: file.name,
      path: "",
      source: "本地影像",
      dataUrl: reader.result,
    };
    samples.push(localSample);
    setActiveSample(samples.length - 1);
  };
  reader.readAsDataURL(file);
}

function buildReport(result, params, cost) {
  const gain = ((result.resultStats.avg - result.sourceStats.avg) / Math.max(1, result.sourceStats.avg)) * 100;
  return {
    task: tasks[activeTask].name,
    scene: activeMode,
    role: currentRole,
    source: currentSource?.name || "本地影像",
    params,
    metrics: {
      sourceAverageBrightness: Number(result.sourceStats.avg.toFixed(2)),
      resultAverageBrightness: Number(result.resultStats.avg.toFixed(2)),
      brightnessGainPercent: Number(gain.toFixed(2)),
      latencyMs: cost,
    },
    modules: ["lowlight", "weather", "detail", "fusion"],
    time: new Date().toISOString(),
  };
}

function canvasToDownload(canvas, filename) {
  const link = document.createElement("a");
  link.download = filename;
  link.href = canvas.toDataURL("image/png");
  link.click();
}

function downloadText(filename, text) {
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const link = document.createElement("a");
  link.download = filename;
  link.href = URL.createObjectURL(blob);
  link.click();
  URL.revokeObjectURL(link.href);
}

function saveResult() {
  if (!can("save")) {
    deny("当前角色不能保存结果");
    return;
  }
  if (!lastResultData || !lastRunReport) {
    raiseError("needResult", "请先运行增强，再保存结果");
    return;
  }

  localStorage.setItem(
    storageKeys.savedResult,
    JSON.stringify({
      report: lastRunReport,
      image: resultCanvas.toDataURL("image/png"),
    }),
  );
  addLog("结果已保存到浏览器本地记录");
  showToast("结果已保存");
}

function exportResult() {
  if (!can("export")) {
    deny("当前角色不能导出结果");
    return;
  }
  if (!lastResultData || !lastRunReport) {
    raiseError("needResult", "请先运行增强，再导出结果");
    return;
  }

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  canvasToDownload(resultCanvas, `dark-enhanced-${stamp}.png`);
  downloadText(`dark-enhanced-report-${stamp}.json`, JSON.stringify(lastRunReport, null, 2));
  addLog("已导出增强图片和处理报告");
}

function fuseResult() {
  if (!can("operate")) {
    deny("当前角色不能执行融合");
    return;
  }
  runEnhancement();
  addLog("多源结果融合完成");
}

function can(action) {
  return Boolean(roleRules[currentRole]?.[action]);
}

function deny(message) {
  raiseError("permission", `权限拦截：${message}`);
}

function applyRole(role) {
  currentRole = role;
  clearError("permission");
  document.querySelectorAll("[data-role]").forEach((element) => {
    const action = element.dataset.role;
    const allowed = can(action);
    if (element.tagName === "LABEL") {
      element.classList.toggle("is-locked", !allowed);
      element.querySelector("input").disabled = !allowed;
    } else {
      element.disabled = !allowed;
    }
  });
  setRunReady(imageReady);
}

function showToast(text) {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = text;
  document.body.append(toast);
  setTimeout(() => toast.remove(), 2200);
}

document.addEventListener("click", (event) => {
  const deleteSampleButton = event.target.closest("[data-delete-sample]");
  const editSampleButton = event.target.closest("[data-edit-sample]");
  const taskButton = event.target.closest("[data-task]");
  const modeButton = event.target.closest("[data-mode]");
  const sampleButton = event.target.closest("[data-sample]");
  const actionButton = event.target.closest("[data-action]");

  if (deleteSampleButton) {
    deleteSample(Number(deleteSampleButton.dataset.deleteSample));
    return;
  }
  if (editSampleButton) {
    renameSample(Number(editSampleButton.dataset.editSample));
    return;
  }
  if (taskButton) setActiveTask(Number(taskButton.dataset.task));
  if (modeButton) applyPreset(modeButton.dataset.mode);
  if (sampleButton) setActiveSample(Number(sampleButton.dataset.sample));
  if (event.target.id === "runButton") runEnhancement();
  if (event.target.id === "newTaskButton") {
    if (!can("admin")) {
      deny("当前角色不能新建任务");
      return;
    }
    tasks.unshift({ name: "新增暗光样例任务", type: activeMode, state: "待增强", progress: 0 });
    activeTask = 0;
    renderTasks();
    addLog("创建任务：新增暗光样例任务");
  }
  if (event.target.id === "clearLogButton") {
    if (!can("admin")) {
      deny("当前角色不能清空日志");
      return;
    }
    logs.innerHTML = "";
    localStorage.removeItem(storageKeys.logs);
  }
  if (actionButton) {
    const action = actionButton.dataset.action;
    if (action === "save") saveResult();
    if (action === "export") exportResult();
    if (action === "fuse") fuseResult();
    if (action === "compare") {
      addLog("已锁定原图与增强结果对比");
      showToast("已锁定原图与增强结果对比");
    }
  }
});

roleSelect.addEventListener("change", (event) => {
  applyRole(event.target.value);
  addLog(`切换权限：${event.target.value}`);
  showToast(`当前角色：${event.target.value}`);
});

document.querySelector("#fileInput").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) loadLocalFile(file);
});

document.querySelectorAll("[data-param]").forEach((input) => {
  input.addEventListener("input", () => {
    if (currentImage) runEnhancement();
  });
});

renderTasks();
restoreLogs();
applyRole(currentRole);
setActiveSample(0);
addLog("前端暗光增强算法初始化完成");
