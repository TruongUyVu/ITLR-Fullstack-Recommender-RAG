const form = document.querySelector("[data-course-import]");
const folder = form.elements.documents;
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

if ("webkitdirectory" in folder) button.disabled = false;
else status.textContent = "Trình duyệt này chưa cho phép chọn thư mục.";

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
  button.disabled = true;
  links.replaceChildren();
  showNotices(skipped, []);
  showNotices(review, []);
  hiddenReviews.querySelector("ul").replaceChildren();
  hiddenReviews.hidden = true;
  result.hidden = true;
  const ignored = [];
  const decisions = [];
  try {
    const files = [...folder.files].filter(file => {
      if (extensions.some(extension => file.name.toLowerCase().endsWith(extension))) return true;
      ignored.push({ path: file.webkitRelativePath, reason: "Định dạng chưa được hỗ trợ." });
      return false;
    });
    if (!files.length) throw new Error("Thư mục không có tệp thuộc định dạng được hỗ trợ.");
    if (files.length > limit || files.some(file => file.size > maxSize) ||
        files.reduce((total, file) => total + file.size, 0) > maxTotal) {
      throw new Error("Thư mục vượt giới hạn tải lên. Hãy chọn thư mục nhỏ hơn hoặc chia nhỏ tệp.");
    }
    const body = new FormData();
    body.set("paths", JSON.stringify(files.map(file => file.webkitRelativePath)));
    for (const field of ["title", "category", "level"]) body.set(field, form.elements[field].value);
    for (const file of files) body.append("documents", file);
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
    button.disabled = false;
  }
});
