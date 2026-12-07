const form = document.querySelector("[data-course-import]");
const folder = form.elements.documents;
const filePicker = form.querySelector("[data-import-files]");
const dropZone = form.querySelector("[data-import-drop]");
const selection = form.querySelector("[data-import-selection]");
const button = form.querySelector('button[type="submit"]');
const status = document.querySelector("[data-import-status]");
const result = document.querySelector("[data-import-result]");
const links = document.querySelector("[data-import-links]");
const skipped = document.querySelector("[data-import-skipped]");
const review = document.querySelector("[data-import-review]");
const hiddenReviews = document.querySelector("[data-import-hidden-reviews]");
const extensions = form.dataset.extensions.split(",");
const limit = Number(form.dataset.maxFiles);
const maxSize = Number(form.dataset.maxFileBytes);
const maxTotal = Number(form.dataset.maxTotalBytes);

let selected = [];
let busy = false;
let selectionVersion = 0;
if (!("webkitdirectory" in folder)) folder.disabled = true;

function choose(entries) {
  const roots = new Set(entries.map(entry => entry.path.split("/")[0]));
  const oneFolder = roots.size === 1 && entries.every(entry => entry.path.includes("/"));
  const root = form.elements.title.value.trim().replace(/[\\/\u0000-\u001f]/g, " ").trim() || "Tài liệu nhập";
  selected = entries.map(entry => ({ file: entry.file, path: oneFolder ? entry.path : root + "/" + entry.path }));
  const supported = selected.filter(entry => extensions.some(ext => entry.file.name.toLowerCase().endsWith(ext)));
  if (supported.length > limit || supported.some(entry => entry.file.size > maxSize) ||
      supported.reduce((total,entry) => total + entry.file.size,0) > maxTotal) {
    selected = [];
    throw new Error("Tài liệu vượt giới hạn tải lên. Hãy chọn ít tệp hơn hoặc chia nhỏ thư mục.");
  }
  selection.textContent = entries.length + " tệp đã chọn, " + supported.length + " tệp thuộc định dạng hỗ trợ.";
  button.disabled = !supported.length;
}

for (const picker of [filePicker, folder]) picker.addEventListener("change", () => {
  if (busy) return;
  selectionVersion++;
  try {
    choose([...picker.files].map(file => ({ file, path: file.webkitRelativePath || file.name })));
    status.textContent = "";
  } catch (error) {
    selection.textContent = error.message;
    button.disabled = true;
  }
});

async function readDroppedEntries(entries, fallbackFiles) {
  const files = [];
  let visited = 0;
  async function visit(entry, parent = "") {
    if (++visited > 2000) throw new Error("Thư mục quá nhiều mục. Hãy chọn thư mục con nhỏ hơn.");
    const path = parent + entry.name;
    if (entry.isFile) {
      const file = await new Promise((resolve,reject) => entry.file(resolve,reject));
      files.push({ file, path });
      const supported = files.filter(item => extensions.some(ext => item.file.name.toLowerCase().endsWith(ext)));
      if (supported.length > limit) throw new Error("Vượt số tệp được hỗ trợ trong một lượt nhập.");
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const children = await new Promise((resolve,reject) => reader.readEntries(resolve,reject));
        if (!children.length) break;
        for (const child of children) await visit(child, path + "/");
      }
    }
  }
  if (entries.length) for (const entry of entries) await visit(entry);
  else for (const file of fallbackFiles) files.push({ file, path: file.name });
  return files;
}

for (const name of ["dragover","drop"]) window.addEventListener(name, event => {
  if ([...(event.dataTransfer?.types || [])].includes("Files")) event.preventDefault();
});
dropZone.addEventListener("dragover", event => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = busy ? "none" : "copy";
});
dropZone.addEventListener("drop", async event => {
  event.preventDefault();
  if (busy) return;
  const version = ++selectionVersion;
  const entries = [...event.dataTransfer.items].filter(item => item.kind === "file")
    .map(item => item.webkitGetAsEntry?.()).filter(Boolean);
  const fallback = [...event.dataTransfer.files];
  button.disabled = true;
  selection.textContent = "Đang đọc danh sách tài liệu…";
  try {
    const files = await readDroppedEntries(entries, fallback);
    if (version !== selectionVersion) return;
    if (!files.length) throw new Error("Chưa đọc được tài liệu. Hãy dùng nút Chọn tài liệu hoặc Chọn thư mục.");
    choose(files);
    status.textContent = "";
  } catch (error) {
    if (version !== selectionVersion) return;
    selected = [];
    selection.textContent = error.message;
    button.disabled = true;
  }
});

function showNotices(section, items) {
  section.querySelector("ul").replaceChildren(...items.map(({ path, reason }) => {
    const row = document.createElement("li");
    row.textContent = path + " · " + reason;
    return row;
  }));
  section.hidden = items.length === 0;
}

function courseLink(href, text) {
  const link = document.createElement("a");
  link.className = "btn-ghost";
  link.href = href;
  link.textContent = text;
  return link;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  button.disabled = true;
  filePicker.disabled = folder.disabled = true;
  links.replaceChildren();
  showNotices(skipped, []);
  showNotices(review, []);
  hiddenReviews.querySelector("ul").replaceChildren();
  hiddenReviews.hidden = true;
  result.hidden = true;
  const ignored = [];
  const decisions = [];
  try {
    const files = selected.filter(({ file, path }) => {
      if (extensions.some(extension => file.name.toLowerCase().endsWith(extension))) return true;
      ignored.push({ path, reason: "Định dạng chưa được hỗ trợ." });
      return false;
    });
    if (!files.length) throw new Error("Thư mục không có tệp thuộc định dạng được hỗ trợ.");
    if (files.length > limit || files.some(({file}) => file.size > maxSize) ||
        files.reduce((total, {file}) => total + file.size, 0) > maxTotal) {
      throw new Error("Thư mục vượt giới hạn tải lên. Hãy chọn thư mục nhỏ hơn hoặc chia nhỏ tệp.");
    }
    const body = new FormData();
    body.set("paths", JSON.stringify(files.map(entry => entry.path)));
    for (const field of ["title", "category", "level"]) body.set(field, form.elements[field].value);
    for (const {file} of files) body.append("documents", file);
    status.textContent = "Đang đọc " + files.length + " tệp, tạo bản nháp và thử sinh dữ liệu ẩn…";
    const response = await fetch(form.action, {
      method: "POST",
      headers: { Accept: "application/json", "X-CSRF-Token": form.elements._csrf.value },
      body,
    });
    const data = await response.json().catch(() => null);
    if (data?.skipped) ignored.push(...data.skipped);
    if (data?.review) decisions.push(...data.review);
    if (!response.ok) {
      const fallback = response.status === 403 || response.redirected
        ? "Phiên đăng nhập đã thay đổi. Hãy tải lại trang rồi thử lại."
        : "Chưa nhập được tài liệu. Hãy thử lại.";
      throw new Error(data?.error ?? fallback);
    }
    if (!data?.course || !Number.isInteger(data.course.item_id)) {
      throw new Error("Không nhận được thông tin khóa học. Hãy tải lại trang rồi thử lại.");
    }
    const url = "/admin/courses/" + data.course.item_id;
    links.append(courseLink(url + "/preview", "Xem trước khóa học"), courseLink(url, "Mở quản lý bài học"));
    for (const { id, lessonId, title } of data.hiddenReviews ?? []) {
      const row = document.createElement("li");
      row.append(courseLink(url + "/lessons/" + lessonId + "/hidden-review/" + encodeURIComponent(id), title));
      hiddenReviews.querySelector("ul").append(row);
    }
    hiddenReviews.hidden = !hiddenReviews.querySelector("ul").childElementCount;
    status.textContent = data.course.existing ? "Thư mục này đã được nhập vào khóa “" + data.course.title + "”."
      : "Đã tạo khóa “" + data.course.title + "” với " + data.lessonCount + " bài nháp từ " + data.importedFiles + " tệp.";
    if (!data.course.existing && data.sqlExerciseCount) {
      status.textContent += " Đã tạo " + data.sqlExerciseCount + " bài tập SQL chấm tự động ở dạng nháp.";
      if (data.hiddenReviews?.length) status.textContent += " Có " + data.hiddenReviews.length + " bộ ẩn tự sinh chờ duyệt.";
      if (data.needsHiddenCount) status.textContent += " Cần bổ sung bộ dữ liệu ẩn cho " + data.needsHiddenCount + " bài tập trước khi xuất bản.";
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    showNotices(skipped, ignored);
    showNotices(review, decisions);
    result.hidden = skipped.hidden && review.hidden && !links.childElementCount;
    busy = false;
    filePicker.disabled = false;
    folder.disabled = !("webkitdirectory" in folder);
    button.disabled = !selected.length;
  }
});
