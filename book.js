"use strict";

const materialTemplate = document.getElementById("material-template");
const materialSection = materialTemplate.content.firstElementChild.cloneNode(true);
const byId = (id) => document.getElementById(id) || materialSection.querySelector("#" + id);
const { labels, questions } = JSON.parse(byId("scene-content").textContent);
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
const jump = byId("jump");
const next = byId("next");
const previous = byId("previous");
const status = byId("status");
const attachmentTypes = ["material", "answer", "icon"];
const profileKey = "profile";
const profileName = byId("profile-name");
profileName.placeholder = labels.namePlaceholder;
const questionStore = "questions-v2";
const imageUrls = {};
let unity;
let database;
let activePage = -3;
let pageCount;
let activeFigure = null;
let reportQuestions;
let records = [];
let pendingWrites = 0;
let pendingImages = 0;
let loadMessage = "";
let saveError = "";
let imageError = "";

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
  transaction.objectStore(questionStore).put(record, record.page);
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
}

function renderQuestion(prompt) {
  const record = records[activePage] || {};
  question.value = record.text ?? prompt;
  if (activeFigure) {
    materialTemplate.after(materialSection);
    displayImage("material", record.material);
  } else {
    materialSection.remove();
    displayImage("material", null);
  }
  displayImage("answer", record.answer);
}

function goTo(page) {
  unity.SendMessage("TestBook", "OpenPage", String(page));
}

window.testBookSetReportQuestions = (json) => { reportQuestions = { ...JSON.parse(json), questions }; };

window.testBookShowPage = (page, total, subject) => {
  const previousPage = activePage;
  const initial = pageCount === undefined;
  activePage = page;
  activeFigure = sceneFigures.get(page + 1) || null;

  if (initial) {
    pageCount = total;
    jump.add(new Option("表紙", -3));
    jump.add(new Option("回答方法", -2));
    jump.add(new Option("回答者情報", -1));
    for (let index = 0; index < total; index++) {
      jump.add(new Option("第" + (index + 1) + "問", index));
    }
    jump.add(new Option("提出画面", total));
  }
  jump.value = String(page);

  const isFinish = page === total;
  const isQuestion = page >= 0 && page < total;
  byId("finish").hidden = !isFinish;
  if (isFinish) byId("answer-count").textContent = answerSummary();
  byId("overview").hidden = !isQuestion;
  byId("meter").hidden = !isQuestion;
  byId("sheet").hidden = !isQuestion;
  byId("cover").hidden = page !== -3;
  next.classList.toggle("cover-next", page === -3);
  byId("guide").hidden = page !== -2;
  byId("profile").hidden = page !== -1;
  if (page === -1) {
    const profile = records[profileKey] || {};
    profileName.value = profile.name ?? "";
    displayImage("icon", profile.icon);
  }
  previous.hidden = page === -3;
  previous.textContent = page === -2 ? "← 表紙" : page === -1 ? "← 回答方法" : page === 0 ? "← アイコンと名前" : "← 前の問題";
  next.hidden = isFinish;
  next.textContent = page === -3 ? "回答方法へ →" : page === -2 ? "回答者情報設定へ→" : page === -1 ? "第1問へ →" : page === total - 1 ? "最後のページへ →" : "次の問題 →";
  if (isQuestion) {
    byId("page-number").textContent = `${subject}　 第 ${page + 1} 問 ／ ${total} 問`;
    byId("question-points").textContent = `配点 ${questions.points[page]} 点`;
    byId("meter").max = total;
    byId("meter").value = page + 1;
    if (previousPage !== page || initial) renderQuestion(questions.prompts[page]);
  }

  materialSection.toggleAttribute("inert", !isQuestion);
  byId("book").hidden = false;
  if (previousPage !== page) {
    const panel = byId(isQuestion ? "sheet" : isFinish ? "finish" : page === -3 ? "cover" : page === -2 ? "guide" : "profile");
    panel.classList.remove("turn-forward", "turn-back");
    void panel.offsetWidth;
    panel.classList.add(page > previousPage ? "turn-forward" : "turn-back");
    const heading = isQuestion ? byId("page-number") : panel.querySelector("h2");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
};

function fitImage(file, maxSize) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(url);
      try {
        const scale = Math.min(1, maxSize / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Image encoding failed")), "image/jpeg", 0.88);
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Image decoding failed"));
    };
    image.src = url;
  });
}

const latestImages = new Map();

async function attachImage(event, type) {
  const isIcon = type === "icon";
  const page = isIcon ? profileKey : activePage;
  const file = event.target.files[0];
  event.target.value = "";
  if (!file || (isIcon ? activePage !== -1 : page < 0 || page >= pageCount)) return;
  const key = page + ":" + type;
  const token = {};
  latestImages.set(key, token);
  imageError = "";
  pendingImages++;
  updateStatus();
  try {
    const blob = await fitImage(file, isIcon ? 512 : 2000);
    if (latestImages.get(key) !== token) return;
    save(page, { [type]: blob });
    if (isIcon ? activePage === -1 : page === activePage) displayImage(type, blob);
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

profileName.addEventListener("input", () => save(profileKey, { name: profileName.value }));
question.addEventListener("input", () => save(activePage, { text: question.value }));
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
const reportStatus = byId("report-status");
const submitButton = byId("submit-report");
const submissionKey = "submission";
const submissionEndpoint = "https://esprit.sakura.ne.jp/testbook/api/index.php?action=submit";
let sending = false;
let reportSession = 0;

function clearReport() {
  document.body.classList.remove("report-ready");
  reportItems.replaceChildren();
  reportProfile.replaceChildren();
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
  if (pendingImages || !reportQuestions) return;
  const session = ++reportSession;
  clearReport();
  submitButton.disabled = true;
  reportStatus.textContent = "画像を準備しています…";
  byId("report-summary").textContent = answerSummary();

  const { subjects, pagesPerSubject, questions } = reportQuestions;
  const figures = new Map(questions.figures.map(figure => [figure.number, figure]));
  const pending = [];
  const profile = records[profileKey] || {};
  if (profile.icon) pending.push(reportImage(reportProfile, profile.icon, "回答者のアイコン", "report-icon"));
  if (profile.name?.trim()) {
    reportProfile.append(reportElement("p", "名前　" + profile.name.trim()));
  }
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

  document.title = labels.title + " 回答結果";
  document.querySelector("main").hidden = true;
  byId("report").hidden = false;
  window.scrollTo(0, 0);
  byId("report-title").focus({ preventScroll: true });
  await Promise.all(pending);
  if (session !== reportSession) return;
  const receipt = records[submissionKey]?.receipt;
  reportStatus.textContent = receipt ? "提出済みです。受付番号 " + receipt : "";
  submitButton.disabled = Boolean(receipt);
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
async function submitReport() {
  if (sending || records[submissionKey]?.receipt || !reportQuestions) return;
  sending = true;
  submitButton.disabled = true;
  byId("report-back").disabled = true;
  reportStatus.textContent = "提出しています…";

  try {
    const id = records[submissionKey]?.id || crypto.randomUUID();
    if (!records[submissionKey]?.id) {
      save(submissionKey, { id });
    }
    const { subjects, pagesPerSubject, questions } = reportQuestions;
    const profile = records[profileKey] || {};
    const form = new FormData();
    const answers = questions.prompts.map((prompt, index) => {
      const record = records[index] || {};
      const image = record.answer ? "answer-" + (index + 1) : null;
      if (image) form.set(image, record.answer, image + ".jpg");
      return {
        number: index + 1,
        subject: subjects[Math.floor(index / pagesPerSubject)] ?? "その他",
        question: record.text ?? prompt,
        image
      };
    });
    if (profile.icon) form.set("icon", profile.icon, "icon.jpg");
    form.set("submission", JSON.stringify({
      schemaVersion: 1,
      id,
      name: profile.name?.trim() ?? "",
      icon: profile.icon ? "icon" : null,
      answers
    }));

    const response = await fetch(submissionEndpoint, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(90000)
    });
    if (!response.ok) throw new Error("Submission HTTP " + response.status);

    const receipt = await response.json();
    if (receipt.id !== id || !receipt.submittedAt) throw new Error("Invalid submission receipt");
    save(submissionKey, { receipt: receipt.id });
    reportStatus.textContent = "提出しました。受付番号 " + receipt.id;
  } catch (error) {
    reportStatus.textContent = "提出できませんでした。通信状況を確認し、もう一度「提出する」を押してください。";
    submitButton.disabled = false;
    console.error(error);
  } finally {
    sending = false;
    byId("report-back").disabled = false;
  }
}

submitButton.addEventListener("click", submitReport);

window.addEventListener("beforeunload", (event) => {
  if (!sending && !pendingImages && !unsaved.size) return;
  event.preventDefault();
  event.returnValue = true;
});

async function start() {
  try {
    database = await openDatabase();
    for (const record of await loadRecords()) records[record.page] = record;
  } catch (error) {
    saveError = "このブラウザーでは保存領域を利用できません。ページを閉じると入力が消えます。";
  }

  const { loaderUrl, config } = window.testBookBuild;
  const loader = document.createElement("script");
  loader.src = loaderUrl;
  loader.onerror = () => {
    loadMessage = "Unity の読み込みに失敗しました。ページを再読み込みしてください。";
    updateStatus();
  };
  loader.onload = async () => {
    try {
      unity = await createUnityInstance(byId("unity-canvas"), config);
      goTo(-3);
      updateStatus();
    } catch (error) {
      loadMessage = "学力テストを起動できませんでした。WebGL 2 対応のブラウザーで開いてください。";
      updateStatus();
      console.error(error);
    }
  };
  document.head.append(loader);
}

start();

















