"use strict";

const materialTemplate = document.getElementById("material-template");
const materialSection = materialTemplate.content.firstElementChild.cloneNode(true);
const byId = (id) => document.getElementById(id) || materialSection.querySelector("#" + id);
const { labels, questions } = JSON.parse(byId("scene-content").textContent);
const { subjectNames: subjects, pagesPerSubject } = labels;
const pageCount = questions.prompts.length;
const sceneFigures = new Map(questions.figures.map(figure => [figure.number, figure]));
const question = byId("question");
for (const [variable, value] of Object.entries({
  "--scene-background": labels.background,
  "--ink": labels.ink,
  "--scene-paper": labels.paper,
  "--scene-cover-text": labels.coverText,
  "--scene-image-well": labels.imageWell
})) {
  document.documentElement.style.setProperty(variable, value);
}
question.placeholder = labels.placeholder;
document.title = labels.title;
for (const root of [document, materialSection]) {
  for (const element of root.querySelectorAll("[data-scene-text]")) {
    element.textContent = labels[element.dataset.sceneText];
  }
}
let patternDensity;
function updatePatternScale() {
  const density = window.devicePixelRatio;
  document.body.style.setProperty("--pattern-native-width", (1170 / density) + "px");
  patternDensity?.removeEventListener("change", updatePatternScale);
  patternDensity = window.matchMedia("(resolution: " + density + "dppx)");
  patternDensity.addEventListener("change", updatePatternScale);
}
window.addEventListener("resize", updatePatternScale);
updatePatternScale();

const jump = byId("jump");
const next = byId("next");
const previous = byId("previous");
const status = byId("status");
const attachmentTypes = ["material", "answer", "icon"];
const coverPage = -4;
const guidePage = -3;
const profilePage = -2;
const predictionPage = -1;
const profileKey = "profile";
const rankInput = byId("predicted-rank");
const motivationInput = byId("motivation");
const profileName = byId("profile-name");
profileName.placeholder = labels.namePlaceholder;
const questionStore = "questions-v2";
const imageUrls = {};
const latestImages = new Map();
let database;
let activePage = coverPage;
let activeFigure = null;
let records = [];
let pendingWrites = 0;
let pendingImages = 0;
let loadMessage = "";
let saveError = "";
let imageError = "";
const attemptKey = "attempt-reset";
let attemptToken = "";
let reloadingAttempt = false;
const attemptChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("test-book-attempt") : null;
attemptChannel?.addEventListener("message", event => {
  if (database && event.data !== attemptToken) reloadAttempt();
});

function reloadAttempt() {
  reloadingAttempt = true;
  window.location.reload();
}

function updateStatus() {
  status.textContent = loadMessage || imageError || saveError ||
    (pendingImages ? "画像を処理中…" : pendingWrites ? "保存中…" : "");
  status.classList.toggle("error", Boolean(imageError || saveError));
  byId("finish-button").disabled = pendingImages > 0;
  if (activePage === pageCount) byId("answer-count").textContent = answerSummary();
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("test-book", 2);
    request.onupgradeneeded = (event) => {
      const current = request.result.createObjectStore(questionStore);
      if (event.oldVersion !== 1) return;

      // The first edition used the question position as the storage key.
      const previousPages = new Map(questions.legacyQuestionNumbers.map((number, page) => [number - 1, page]));
      const previous = request.transaction.objectStore("questions").openCursor();
      previous.onsuccess = () => {
        const cursor = previous.result;
        if (!cursor) return;
        const page = previousPages.get(cursor.key);
        if (page !== undefined) current.put({ ...cursor.value, page }, page);
        cursor.continue();
      };
    };
    request.onblocked = () => {
      loadMessage = "更新するには、学力テストを開いている他のタブを閉じてください。";
      updateStatus();
    };
    request.onsuccess = () => {
      loadMessage = "";
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

function loadRecords() {
  return new Promise((resolve, reject) => {
    const request = database.transaction(questionStore).objectStore(questionStore).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const unsaved = new Map();

function save(page, changes) {
  const record = { ...records[page], ...changes, page };
  records[page] = record;
  unsaved.set(page, record);
  writeRecord(record);
}

function writeRecord(record) {
  if (!database) return;
  pendingWrites++;
  updateStatus();
  const transaction = database.transaction(questionStore, "readwrite");
  transaction.oncomplete = () => {
    if (unsaved.get(record.page) === record) unsaved.delete(record.page);
    if (!unsaved.size) saveError = "";
    pendingWrites--;
    updateStatus();
  };
  transaction.onabort = () => {
    pendingWrites--;
    saveError = "保存に失敗しました。端末の空き容量やブラウザーの設定を確認してください。";
    updateStatus();
  };
  const store = transaction.objectStore(questionStore);
  const token = attemptToken;
  const marker = store.get(attemptKey);
  marker.onsuccess = () => {
    if ((marker.result?.token ?? "") !== token) {
      if (token === attemptToken) reloadAttempt();
      return;
    }
    store.put(record, record.page);
  };
}

function displayImage(type, blob) {
  const image = byId("image-" + type);
  if (imageUrls[type]) URL.revokeObjectURL(imageUrls[type]);
  delete imageUrls[type];
  if (blob) {
    imageUrls[type] = URL.createObjectURL(blob);
    image.src = imageUrls[type];
  } else if (type === "material" && activeFigure) {
    image.src = "figures/" + encodeURIComponent(activeFigure.file) + ".png";
  } else {
    image.removeAttribute("src");
  }
  const visible = Boolean(blob || (type === "material" && activeFigure));
  if (type === "material") {
    image.alt = blob ? "差し替えた図や資料" : activeFigure?.description ?? "";
  }
  image.hidden = !visible;
  byId("hint-" + type).hidden = visible;
  byId("remove-" + type).hidden = !blob;
  if (type === "icon") {
    const preview = byId("profile-preview-icon");
    preview.hidden = !blob;
    if (blob) preview.src = imageUrls.icon;
    else preview.removeAttribute("src");
  }
}

function renderQuestion(prompt) {
  const record = records[activePage] || {};
  question.value = record.text ?? prompt;
  resizeQuestion();
  if (activeFigure) {
    materialTemplate.after(materialSection);
    displayImage("material", record.material);
  } else {
    materialSection.remove();
    displayImage("material", null);
  }
  displayImage("answer", record.answer);
}

function goTo(requestedPage) {
  const page = Math.max(coverPage, Math.min(requestedPage, pageCount));
  const total = pageCount;
  const subject = subjects[Math.floor(page / pagesPerSubject)] ?? "その他";
  const previousPage = activePage;
  const initial = jump.options.length === 0;
  activePage = page;
  activeFigure = sceneFigures.get(page + 1) || null;

  if (initial) {
    jump.add(new Option("表紙", coverPage));
    jump.add(new Option("解答方法", guidePage));
    jump.add(new Option("解答者情報", profilePage));
    jump.add(new Option("順位予想と意気込み", predictionPage));
    for (let index = 0; index < total; index++) {
      jump.add(new Option("第" + (index + 1) + "問", index));
    }
    jump.add(new Option("提出画面", total));
  }
  jump.value = String(page);

  const isFinish = page === total;
  const isQuestion = page >= 0 && page < total;
  const background = isQuestion
    ? Math.min(subjects.length, Math.floor(page / pagesPerSubject)) + 1
    : 0;
  document.body.style.setProperty("--page-pattern", "url(backgrounds/" + background + ".png)");
  byId("finish").hidden = !isFinish;
  if (isFinish) byId("answer-count").textContent = answerSummary();
  byId("overview").hidden = !isQuestion;
  byId("meter").hidden = !isQuestion;
  byId("sheet").hidden = !isQuestion;
  byId("cover").hidden = page !== coverPage;
  next.classList.toggle("cover-next", page === coverPage);
  byId("guide").hidden = page !== guidePage;
  byId("profile").hidden = page !== profilePage;
  byId("prediction").hidden = page !== predictionPage;
  if (page === predictionPage) {
    const profile = records[profileKey] || {};
    rankInput.value = profile.rankDraft ?? "";
    motivationInput.value = profile.motivation ?? "";
  }
  if (page === profilePage) {
    const profile = records[profileKey] || {};
    profileName.value = profile.name ?? "";
    updateProfilePreviewName();
    displayImage("icon", profile.icon);
  }
  previous.hidden = page === coverPage;
  previous.textContent = page === guidePage ? "← 表紙" : page === profilePage ? "← 解答方法" : page === predictionPage ? "← 解答者情報" : page === 0 ? "← 順位予想" : "← 前の問題";
  next.hidden = isFinish;
  next.textContent = page === coverPage ? "解答方法へ →" : page === guidePage ? "解答者情報設定へ→" : page === profilePage ? "順位予想へ →" : page === predictionPage ? "第1問へ →" : page === total - 1 ? "最後のページへ →" : "次の問題 →";
  if (isQuestion) {
    byId("page-number").textContent = `${subject}　 第 ${page + 1} 問 ／ ${total} 問`;
    byId("question-points").textContent = `配点 ${questions.points[page]} 点`;
    byId("meter").max = total;
    byId("meter").value = page + 1;
    if (previousPage !== page || initial) renderQuestion(questions.prompts[page]);
  }

  materialSection.toggleAttribute("inert", !isQuestion);
  byId("book").hidden = false;
  if (isQuestion) resizeQuestion();
  if (previousPage !== page) {
    const panel = byId(isQuestion ? "sheet" : isFinish ? "finish" : page === coverPage ? "cover" : page === guidePage ? "guide" : page === profilePage ? "profile" : "prediction");
    panel.classList.remove("turn-forward", "turn-back");
    void panel.offsetWidth;
    panel.classList.add(page > previousPage ? "turn-forward" : "turn-back");
    const heading = isQuestion ? byId("page-number") : panel.querySelector("h2");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

const maxAttachmentBytes = 1400000;
const cropRatios = { icon: [1, 1], answer: [16, 9], material: [410, 104] };
const cropDialog = byId("image-crop");
const cropPreview = byId("image-crop-preview");
const cropSelection = byId("image-crop-selection");

function chooseImageCrop(image, type) {
  const [ratioWidth, ratioHeight] = cropRatios[type];
  const ratio = ratioWidth / ratioHeight;
  const imageWidth = image.naturalWidth;
  const imageHeight = image.naturalHeight;
  const maxWidth = Math.min(imageWidth, imageHeight * ratio);
  const width = maxWidth * 0.76;
  let crop = { x: (imageWidth - width) / 2, y: (imageHeight - width / ratio) / 2, width, height: width / ratio };
  cropPreview.style.setProperty("--crop-image-ratio", imageWidth / imageHeight);
  image.alt = "";
  image.draggable = false;
  cropPreview.prepend(image);
  cropDialog.returnValue = "cancel";

  function drawCrop() {
    cropSelection.style.left = (100 * crop.x / imageWidth) + "%";
    cropSelection.style.top = (100 * crop.y / imageHeight) + "%";
    cropSelection.style.width = (100 * crop.width / imageWidth) + "%";
    cropSelection.style.height = (100 * crop.height / imageHeight) + "%";
  }

  function moveCrop(start, dx, dy, corner) {
    const clamp = (value, limit) => Math.max(0, Math.min(value, limit));
    if (!corner) {
      crop = { ...start, x: clamp(start.x + dx, imageWidth - start.width), y: clamp(start.y + dy, imageHeight - start.height) };
    } else {
      const sx = Number(corner.dataset.x);
      const sy = Number(corner.dataset.y);
      const x = sx === 1 ? start.x : start.x + start.width;
      const y = sy === 1 ? start.y : start.y + start.height;
      const limit = Math.min(sx === 1 ? imageWidth - x : x, (sy === 1 ? imageHeight - y : y) * ratio);
      const stage = cropPreview.getBoundingClientRect();
      const handleWidth = Math.max(24, 24 * ratio) * imageWidth / stage.width;
      const minimum = Math.min(limit, start.width, Math.max(maxWidth * 0.12, handleWidth));
      const width = Math.max(minimum, Math.min(limit, start.width + (dx * sx + dy * sy / ratio) / (1 + 1 / (ratio * ratio))));
      const height = width / ratio;
      crop = { x: sx === 1 ? x : x - width, y: sy === 1 ? y : y - height, width, height };
    }
    drawCrop();
  }

  return new Promise((resolve) => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let drag;
    cropSelection.addEventListener("pointerdown", (event) => {
      if (drag || event.button !== 0) return;
      cropSelection.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, crop, corner: event.target.closest(".crop-handle") };
    }, options);
    cropSelection.addEventListener("pointermove", (event) => {
      if (drag?.id !== event.pointerId) return;
      const bounds = cropPreview.getBoundingClientRect();
      moveCrop(drag.crop, (event.clientX - drag.x) * imageWidth / bounds.width,
        (event.clientY - drag.y) * imageHeight / bounds.height, drag.corner);
    }, options);
    cropSelection.addEventListener("lostpointercapture", (event) => {
      if (drag?.id === event.pointerId) drag = undefined;
    }, options);
    cropSelection.addEventListener("keydown", (event) => {
      const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!direction) return;
      event.preventDefault();
      const step = maxWidth * (event.shiftKey ? 0.08 : 0.02);
      moveCrop(crop, direction[0] * step, direction[1] * step, event.target.closest(".crop-handle"));
    }, options);
    cropDialog.addEventListener("close", () => {
      listeners.abort();
      image.remove();
      resolve(cropDialog.returnValue === "attach" ? crop : null);
    }, { once: true });
    drawCrop();
    cropDialog.showModal();
  });
}

async function fitImage(file, type, isCurrent) {
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    image.src = url;
    await image.decode();
    if (!isCurrent()) return null;
    const crop = await chooseImageCrop(image, type);
    if (!crop || !isCurrent()) return null;
    const maxSize = type === "icon" ? 512 : 2000;
    const longestSide = Math.max(crop.width, crop.height);

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    const encode = (type, quality) => new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Image encoding failed")), type, quality);
    });
    let scale = Math.min(1, maxSize / longestSide);
    while (true) {
      canvas.width = Math.max(1, Math.round(crop.width * scale));
      canvas.height = Math.max(1, Math.round(crop.height * scale));
      context.imageSmoothingQuality = "high";
      context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
      if (file.type === "image/png") {
        const png = await encode("image/png");
        if (png.size <= maxAttachmentBytes) return png;
      }
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      for (const quality of [0.94, 0.88]) {
        const jpeg = await encode("image/jpeg", quality);
        if (jpeg.size <= maxAttachmentBytes) return jpeg;
      }
      scale *= 0.8;
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function attachImage(event, type) {
  const isIcon = type === "icon";
  const page = isIcon ? profileKey : activePage;
  const file = event.target.files[0];
  event.target.value = "";
  if (!file || pendingImages || (isIcon ? activePage !== profilePage : page < 0 || page >= pageCount)) return;
  const key = page + ":" + type;
  const token = {};
  latestImages.set(key, token);
  imageError = "";
  pendingImages++;
  updateStatus();
  try {
    const isCurrent = () => latestImages.get(key) === token;
    const blob = await fitImage(file, type, isCurrent);
    if (!blob || !isCurrent()) return;
    save(page, { [type]: blob });
    if (isIcon ? activePage === profilePage : page === activePage) displayImage(type, blob);
  } catch (error) {
    if (latestImages.get(key) === token) {
      imageError = "画像を読み込めませんでした。JPEGやPNGの画像を選んでください。";
    }
  } finally {
    if (latestImages.get(key) === token) latestImages.delete(key);
    pendingImages--;
    updateStatus();
  }
}

function updateProfilePreviewName() {
  const name = profileName.value.trim();
  const preview = byId("profile-preview-name");
  preview.textContent = name || "名前未設定";
  preview.title = name;
}

profileName.addEventListener("input", () => {
  updateProfilePreviewName();
  save(profileKey, { name: profileName.value });
});
rankInput.addEventListener("input", () => {
  const rank = rankInput.value.normalize("NFKC").trim();
  if (rank !== "" && (!/^\d+$/.test(rank) || !Number.isSafeInteger(Number(rank)) || Number(rank) < 1)) {
    rankInput.value = records[profileKey]?.rankDraft ?? "";
    return;
  }
  rankInput.value = rank;
  save(profileKey, { rankDraft: rank });
});
motivationInput.addEventListener("input", () => save(profileKey, { motivation: motivationInput.value }));
byId("motivation-done").addEventListener("click", () => {
  motivationInput.blur();
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: "nearest" });
});

function predictedRank(profile) {
  const rank = Number(profile.rankDraft);
  return Number.isSafeInteger(rank) && rank >= 1 ? rank : null;
}

function resizeQuestion() {
  if (!question.offsetWidth) return;
  question.style.height = "";
  question.style.height = (question.scrollHeight + question.offsetHeight - question.clientHeight) + "px";
}

window.addEventListener("resize", resizeQuestion);
document.fonts?.ready.then(resizeQuestion);
question.addEventListener("input", () => {
  resizeQuestion();
  save(activePage, { text: question.value });
});
jump.addEventListener("change", () => goTo(Number(jump.value)));
previous.addEventListener("click", () => goTo(activePage - 1));
next.addEventListener("click", () => goTo(activePage + 1));
byId("camera-button").addEventListener("click", () => byId("camera").click());
byId("camera").addEventListener("change", (event) => attachImage(event, "answer"));

for (const type of attachmentTypes) {
  byId("pick-" + type).addEventListener("change", (event) => attachImage(event, type));
  byId("remove-" + type).addEventListener("click", () => {
    const page = type === "icon" ? profileKey : activePage;
    latestImages.delete(page + ":" + type);
    save(page, { [type]: null });
    displayImage(type, null);
    byId("pick-" + type).focus();
  });
}

function answerSummary() {
  const answered = records.filter(record => record?.answer).length;
  return `解答写真の添付 ${answered}／${pageCount} 問`;
}

const reportUrls = [];
const reportItems = byId("report-items");
const reportProfile = byId("report-profile");
const reportPrediction = byId("report-prediction");
const reportStatus = byId("report-status");
const submitButton = byId("submit-report");
const submissionKey = "submission";
const submissionEndpoint = "https://esprit.sakura.ne.jp/testbook/api/index.php?action=submit";
let sending = false;
let checkingSubmission = false;
let reportSession = 0;

function newSubmissionId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

async function fetchWithTimeout(url, options, milliseconds) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), milliseconds);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readSubmissionStatus(id) {
  const url = new URL(submissionEndpoint);
  url.searchParams.set("action", "submission-status");
  url.searchParams.set("id", id);
  const response = await fetchWithTimeout(url, { cache: "no-store" }, 8000);
  if (!response.ok) return null;
  const state = await response.json();
  return state.id === id && typeof state.exists === "boolean" ? state : null;
}

function clearDeletedAttempt(receipt) {
  if (!database) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const stores = database.objectStoreNames.contains("questions") ? [questionStore, "questions"] : [questionStore];
    const transaction = database.transaction(stores, "readwrite");
    const active = transaction.objectStore(questionStore);
    const current = active.get(submissionKey);
    let cleared = false;
    let nextToken = "";
    current.onsuccess = () => {
      if (current.result?.receipt !== receipt) return;
      nextToken = newSubmissionId();
      for (const name of stores) transaction.objectStore(name).clear();
      active.put({page: attemptKey, token: nextToken}, attemptKey);
      cleared = true;
    };
    transaction.oncomplete = () => {
      if (cleared) {
        attemptToken = nextToken;
        attemptChannel?.postMessage(nextToken);
      }
      resolve(cleared);
    };
    transaction.onabort = () => reject(transaction.error);
  });
}

async function checkSubmissionStatus() {
  const receipt = records[submissionKey]?.receipt;
  if (!receipt || checkingSubmission || sending || document.hidden) return;
  checkingSubmission = true;
  try {
    const state = await readSubmissionStatus(receipt);
    if (state?.exists !== false || records[submissionKey]?.receipt !== receipt) return;
    let cleared;
    try {
      cleared = await clearDeletedAttempt(receipt);
    } catch {
      saveError = "削除済みの提出の下書きを消去できませんでした。ページを開き直すと再確認します。";
      updateStatus();
      return;
    }
    if (!cleared) {
      reloadAttempt();
      return;
    }
    records = [];
    unsaved.clear();
    latestImages.clear();
    if (cropDialog.open) cropDialog.close("cancel");
    saveError = imageError = "";
    for (const type of attachmentTypes) {
      if (imageUrls[type]) URL.revokeObjectURL(imageUrls[type]);
      delete imageUrls[type];
    }
    reportSession++;
    clearReport();
    byId("report").hidden = true;
    document.querySelector("main").hidden = false;
    document.title = labels.title;
    goTo(coverPage);
    window.scrollTo(0, 0);
    updateStatus();
  } catch {
    // Keep local data when the server status cannot be verified.
  } finally {
    checkingSubmission = false;
  }
}

document.addEventListener("visibilitychange", checkSubmissionStatus);
window.addEventListener("focus", checkSubmissionStatus);
window.addEventListener("pageshow", checkSubmissionStatus);
window.setInterval(checkSubmissionStatus, 15000);
function clearReport() {
  document.body.classList.remove("report-ready");
  reportItems.replaceChildren();
  reportProfile.replaceChildren();
  reportPrediction.replaceChildren();
  for (const url of reportUrls.splice(0)) URL.revokeObjectURL(url);
}

function reportElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function reportImage(entry, imageSource, alt, imageClass) {
  const image = document.createElement("img");
  image.className = imageClass;
  image.alt = alt;
  if (typeof imageSource === "string") {
    image.src = imageSource;
  } else {
    image.src = URL.createObjectURL(imageSource);
    reportUrls.push(image.src);
  }
  entry.append(image);
  return image.decode().catch(() => {
    image.replaceWith(reportElement("p", alt + "を読み込めませんでした。"));
  });
}

async function showReport() {
  if (pendingImages) return;
  const session = ++reportSession;
  clearReport();
  submitButton.disabled = true;
  reportStatus.textContent = "画像を準備しています…";
  byId("report-summary").textContent = answerSummary();

  const figures = new Map(questions.figures.map(figure => [figure.number, figure]));
  const pending = [];
  const profile = records[profileKey] || {};
  if (profile.icon) pending.push(reportImage(reportProfile, profile.icon, "解答者のアイコン", "report-icon"));
  if (profile.name?.trim()) {
    reportProfile.append(reportElement("p", "名前　" + profile.name.trim()));
  }
  const rank = predictedRank(profile);
  const motivation = profile.motivation?.trim();
  reportPrediction.hidden = rank === null && !motivation;
  if (rank !== null) reportPrediction.append(reportElement("p", "順位予想　" + rank + "位"));
  if (motivation) reportPrediction.append(reportElement("p", "意気込み　" + motivation));
  for (let index = 0; index < questions.prompts.length; index++) {
    const number = index + 1;
    const record = records[index] || {};
    const figure = figures.get(number);
    const entry = document.createElement("article");
    entry.className = "report-item";
    const heading = reportElement("h3", `第${number}問　${subjects[Math.floor(index / pagesPerSubject)] ?? "その他"}（${questions.points[index]}点）`);
    const prompt = reportElement("p", record.text ?? questions.prompts[index]);
    prompt.className = "report-prompt";
    entry.append(heading, prompt);
    if (figure) {
      pending.push(reportImage(entry, record.material || "figures/" + encodeURIComponent(figure.file) + ".png",
        record.material ? "差し替えた図や資料" : figure.description, "report-figure"));
    }
    entry.append(reportElement("h4", "解答写真"));
    if (record.answer) {
      pending.push(reportImage(entry, record.answer, "第" + number + "問の解答写真", "report-answer"));
    } else {
      entry.append(reportElement("p", "未添付"));
    }
    reportItems.append(entry);
  }

  document.title = labels.title + " 解答結果";
  document.querySelector("main").hidden = true;
  byId("report").hidden = false;
  window.scrollTo(0, 0);
  byId("report-title").focus({ preventScroll: true });
  await Promise.all(pending);
  if (session !== reportSession) return;
  const receipt = records[submissionKey]?.receipt;
  reportStatus.textContent = receipt ? "提出済みです。受付番号 " + receipt : "";
  submitButton.disabled = Boolean(receipt);
  if (receipt) void checkSubmissionStatus();
}

byId("finish-button").addEventListener("click", showReport);
byId("report-back").addEventListener("click", () => {
  reportSession++;
  byId("report").hidden = true;
  document.title = labels.title;
  document.querySelector("main").hidden = false;
  clearReport();
  window.scrollTo(0, 0);
  byId("finish-button").focus({ preventScroll: true });
});
function attachSubmissionImage(form, field, image) {
  const extension = image.type === "image/png" ? ".png" : ".jpg";
  form.set(field, image, field + extension);
}

const submissionPhotoBudget = 7_000_000;

async function shrinkUpload(blob, limit) {
  if (blob.size <= limit) return blob;
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    let scale = Math.min(1, 2000 / Math.max(image.naturalWidth, image.naturalHeight));
    while (true) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const encoded = await new Promise((resolve, reject) => canvas.toBlob(
        result => result ? resolve(result) : reject(new Error("Image encoding failed")), "image/jpeg", 0.86));
      if (encoded.size <= limit) return encoded;
      if (canvas.width === 1 && canvas.height === 1) throw new Error("Could not fit image for submission");
      scale *= Math.min(0.85, Math.sqrt(limit / encoded.size));
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function submitReport() {
  if (sending || records[submissionKey]?.receipt) return;
  sending = true;
  submitButton.disabled = true;
  byId("report-back").disabled = true;
  reportStatus.textContent = "提出しています…";

  let id;
  let requestStarted = false;
  try {
    id = records[submissionKey]?.id || newSubmissionId();
    if (!records[submissionKey]?.id) {
      save(submissionKey, { id });
    }
    const profile = records[profileKey] || {};
    const form = new FormData();
    const photos = [];
    const answers = questions.prompts.map((prompt, index) => {
      const record = records[index] || {};
      const image = record.answer ? "answer-" + (index + 1) : null;
      if (image) photos.push([image, record.answer]);
      return {
        number: index + 1,
        subject: subjects[Math.floor(index / pagesPerSubject)] ?? "その他",
        question: record.text ?? prompt,
        image
      };
    });
    if (profile.icon) photos.push(["icon", profile.icon]);
    form.set("submission", JSON.stringify({
      schemaVersion: 1,
      id,
      name: profile.name?.trim() ?? "",
      icon: profile.icon ? "icon" : null,
      predictedRank: predictedRank(profile),
      motivation: profile.motivation?.trim() ?? "",
      answers
    }));

    const totalBytes = photos.reduce((size, [, blob]) => size + blob.size, 0);
    const imageLimit = totalBytes > submissionPhotoBudget
      ? Math.floor(submissionPhotoBudget / photos.length) : submissionPhotoBudget;
    if (totalBytes > submissionPhotoBudget) reportStatus.textContent = "解答写真を送信用に調整しています…";
    for (const [field, blob] of photos) {
      attachSubmissionImage(form, field, await shrinkUpload(blob, imageLimit));
    }

    reportStatus.textContent = "提出しています…";
    requestStarted = true;
    const response = await fetchWithTimeout(submissionEndpoint, { method: "POST", body: form }, 180000);
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      throw Object.assign(new Error("Submission HTTP " + response.status), { status: response.status, detail: detail?.error });
    }

    const receipt = await response.json();
    if (receipt.id !== id || !receipt.submittedAt) throw new Error("Invalid submission receipt");
    save(submissionKey, { receipt: receipt.id });
    reportStatus.textContent = "提出しました。受付番号 " + receipt.id;
  } catch (error) {
    if (requestStarted && !error.status) {
      const state = await readSubmissionStatus(id).catch(() => null);
      if (state?.exists === true) {
        save(submissionKey, { receipt: id });
        reportStatus.textContent = "提出しました。受付番号 " + id;
        return;
      }
    }
    if (error.status === 413 || error.detail === "Submission is missing") {
      reportStatus.textContent = "サーバーの送信容量の上限に達しました。このページを閉じずに、管理者にご連絡ください。";
    } else if (error.detail === "Missing or invalid image") {
      reportStatus.textContent = "サーバーが添付画像をすべて受け取れませんでした。このページを閉じずに、管理者にご連絡ください。";
    } else {
      reportStatus.textContent = "提出できませんでした。通信状況を確認し、もう一度「提出する」を押してください。";
    }
    submitButton.disabled = false;
    console.error(error);
  } finally {
    sending = false;
    byId("report-back").disabled = false;
  }
}

submitButton.addEventListener("click", submitReport);

window.addEventListener("beforeunload", (event) => {
  if (reloadingAttempt || (!sending && !pendingImages && !unsaved.size)) return;
  event.preventDefault();
  event.returnValue = true;
});

async function start() {
  try {
    database = await openDatabase();
    for (const record of await loadRecords()) {
      if (record.page === attemptKey) attemptToken = record.token;
      else records[record.page] = record;
    }
  } catch (error) {
    saveError = "このブラウザーでは保存領域を利用できません。ページを閉じると入力が消えます。";
  }

  goTo(coverPage);
  updateStatus();
  void checkSubmissionStatus();
}

start();


















