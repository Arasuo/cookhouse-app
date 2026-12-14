const one = (selector) => document.querySelector(selector);
const all = (selector) => document.querySelectorAll(selector);
const downloads = one("#downloads");
const screenshot = one("#screenshot");
const isMobile =
  /iPhone|iPad|Android|Mobile/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const system = isMobile
  ? null
  : /Windows/.test(navigator.userAgent)
    ? "Windows"
    : /Macintosh/.test(navigator.userAgent)
      ? "Mac"
      : null;

if (system) {
  for (const label of all("[data-label]")) label.textContent = "Download for " + system;
}
if (system === "Windows") one(".systems").prepend(one('[data-os="windows"]'));

for (const link of all("[data-download]")) {
  link.addEventListener("click", (event) => {
    if (!downloads.showModal || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    downloads.showModal();
    downloads.scrollTop = 0;
  });
}
for (const modal of all("dialog")) {
  modal.querySelector(".close").addEventListener("click", () => modal.close());
  modal.addEventListener("click", (event) => {
    if (event.target !== modal) return;
    const { left, right, top, bottom } = modal.getBoundingClientRect();
    if (
      event.clientX < left ||
      event.clientX > right ||
      event.clientY < top ||
      event.clientY > bottom
    )
      modal.close();
  });
}
one("#read-warning").addEventListener("click", (event) => {
  event.preventDefault();
  downloads.close();
  const warning = one("#safety");
  warning.open = true;
  warning.scrollIntoView({ block: "center" });
  warning.querySelector("summary").focus({ preventScroll: true });
});
for (const link of all("[data-os]")) {
  link.addEventListener("click", () => {
    for (const file of all("[data-os]")) file.classList.toggle("picked", link === file);
    one("#after-title").textContent = "Next, install Cookhouse";
    one("#install").textContent =
      link.dataset.os === "windows"
        ? "Open the downloaded .exe file, follow the installer, and find Cookhouse in Start."
        : "Open the .dmg file. Drag Cookhouse to Applications, then open it from there.";
  });
}

const stages = ["The idea", "The kitchen", "The reading tracker"];
function showStep(index) {
  for (const step of all(".step"))
    step.setAttribute("aria-pressed", String(Number(step.dataset.step) === index));
  for (const panel of all("[data-panel]")) panel.hidden = Number(panel.dataset.panel) !== index;
  one(".status").textContent = "Example • " + stages[index];
}
for (const control of all("[data-step]")) {
  control.addEventListener("click", () => {
    const index = Number(control.dataset.step);
    const inside = control.closest(".demo-panel");
    showStep(index);
    if (inside) {
      const next = index === 2 ? one("#book") : one('[data-team="head"]');
      next.focus({ preventScroll: true });
    }
    if (matchMedia("(max-width: 800px)").matches)
      one("#example").scrollIntoView({ block: "nearest" });
  });
}
one("[data-demo]").addEventListener("click", () => showStep(1));
const assignments = {
  head: ["Head chef", "I’m splitting the idea into shelves, controls and reading goals."],
  design: ["Design", "I’m laying out the bookshelves and picking colors for each status."],
  engineering: ["Engineering", "I’m making the Add book button and checkboxes work."],
  data: ["Data", "I’m counting finished books and tracking the yearly goal."],
};
for (const team of all("[data-team]")) {
  team.addEventListener("click", () => {
    for (const other of all("[data-team]"))
      other.setAttribute("aria-pressed", String(team === other));
    const [name, message] = assignments[team.dataset.team];
    const role = document.createElement("strong");
    role.textContent = name;
    one("#assignment").replaceChildren(role, " " + message);
  });
}
one("#zoom").addEventListener("click", () => screenshot.showModal());
screenshot.addEventListener("close", () => one("#zoom").focus({ preventScroll: true }));
let copyTimer;
one("#copy-idea").addEventListener("click", async () => {
  const text = one("#idea-text");
  const label = one("#copy-idea span");
  try {
    await navigator.clipboard.writeText(text.textContent.trim().replace(/\s+/g, " "));
    label.textContent = "Copied!";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    label.textContent = "Text selected";
  }
  one(".status").textContent = label.textContent;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    label.textContent = "Copy idea";
  }, 2600);
});

const list = one("#books");
const goal = one("#goal");
const title = one("#book");
const progress = one("#reading-progress");
function updateProgress() {
  const total = Math.max(1, Math.min(99, Math.floor(goal.valueAsNumber) || 1));
  const read = list.querySelectorAll("input:checked").length;
  progress.max = total;
  progress.value = read;
  one("#progress-label").textContent =
    read >= total ? read + " finished · Goal reached!" : read + " of " + total + " finished";
}
function addBook(name, finished = false) {
  const row = document.createElement("li");
  const label = document.createElement("label");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = finished;
  const text = document.createElement("span");
  text.textContent = name;
  const state = document.createElement("small");
  const update = () => {
    state.textContent = box.checked ? "Finished" : "Want to read";
    updateProgress();
  };
  box.addEventListener("change", update);
  label.append(box, text);
  row.append(label, state);
  list.prepend(row);
  update();
}
function resetExample() {
  list.replaceChildren();
  goal.value = "5";
  title.value = "";
  addBook("Little Women", true);
  addBook("Treasure Island");
  addBook("The Secret Garden");
}
one("#add-book").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = title.value.trim();
  if (!value) {
    title.focus();
    return;
  }
  addBook(value);
  list.scrollTop = 0;
  title.value = "";
  title.focus();
  one(".status").textContent = "Book added to your example.";
});
goal.addEventListener("input", updateProgress);
goal.addEventListener("change", () => {
  goal.value = String(progress.max);
});
one("#reset").addEventListener("click", () => {
  resetExample();
  one(".status").textContent = "Example reset.";
});
resetExample();
