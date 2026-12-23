(() => {
  "use strict";

  const CONFIG_KEY = "household-budget-config";
  const API_ROOT = "https://api.github.com";
  const FILE_PATH = "budget.json";
  const REQUEST_TIMEOUT = 12000;
  const SAVE_DELAY = 650;
  const ERROR_KEY = "Key rejected";
  const ERROR_REPOSITORY = "Repository not found or no access";
  const ERROR_GITHUB = "Could not reach GitHub";
  const SVG_NS = "http://www.w3.org/2000/svg";

  const setup = document.querySelector("#setup");
  const setupForm = document.querySelector("#setup-form");
  const setupError = document.querySelector("#setup-error");
  const appRoot = document.querySelector("#budget-app");

  let config = readConfig();
  let budget = emptyBudget();
  let fileSha = null;
  let saveTimer = null;
  let saving = false;
  let pendingSave = false;
  let expandedCategory = null;
  let refreshInProgress = false;
  let statusMessage = "Saved";
  let statusError = false;

  function emptyBudget() {
    return { total: 0, cats: [] };
  }

  function cleanName(value) {
    return typeof value === "string" ? Array.from(value).slice(0, 80).join("") : "";
  }

  function cleanAmount(value) {
    const amount = Number(value);
    return Number.isFinite(amount) && amount >= 0 ? amount : 0;
  }

  function cleanBudget(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return emptyBudget();
    }

    const cats = Array.isArray(value.cats) ? value.cats : [];
    return {
      total: cleanAmount(value.total),
      cats: cats.filter((category) => category && typeof category === "object").map((category) => ({
        name: cleanName(category.name),
        budget: cleanAmount(category.budget),
        items: Array.isArray(category.items)
          ? category.items.filter((item) => item && typeof item === "object").map((item) => ({
            name: cleanName(item.name),
            amount: cleanAmount(item.amount),
          }))
          : [],
      })),
    };
  }

  function readConfig() {
    try {
      const saved = localStorage.getItem(CONFIG_KEY);
      if (!saved) return null;
      const value = JSON.parse(saved);
      if (typeof value.repository !== "string" || typeof value.token !== "string"
          || (value.role !== "editor" && value.role !== "viewer")) {
        localStorage.removeItem(CONFIG_KEY);
        return null;
      }
      const [owner, repo] = value.repository.split("/");
      if (!owner || !repo || value.repository.split("/").length !== 2) {
        localStorage.removeItem(CONFIG_KEY);
        return null;
      }
      return { owner, repo, token: value.token, role: value.role };
    } catch {
      localStorage.removeItem(CONFIG_KEY);
      return null;
    }
  }

  function apiUrl(path) {
    const owner = encodeURIComponent(config.owner);
    const repo = encodeURIComponent(config.repo);
    return `${API_ROOT}/repos/${owner}/${repo}/${path}`;
  }

  function errorForStatus(status) {
    if (status === 401) return ERROR_KEY;
    if (status === 404) return ERROR_REPOSITORY;
    return ERROR_GITHUB;
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    try {
      const response = await fetch(url, {
        ...options,
        cache: "no-store",
        signal: controller.signal,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${config.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...options.headers,
        },
      });
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { response, body };
    } catch {
      throw new Error(ERROR_GITHUB);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  function decodeBase64Utf8(value) {
    const binary = atob(value.replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }

  function encodeBase64Utf8(value) {
    const bytes = new TextEncoder().encode(value);
    let binary = "";
    for (let index = 0; index < bytes.length; index += 1) {
      binary += String.fromCharCode(bytes[index]);
    }
    return btoa(binary);
  }

  async function loadRemote() {
    const repository = await request(apiUrl(""));
    if (!repository.response.ok) {
      throw new Error(errorForStatus(repository.response.status));
    }

    const file = await request(apiUrl(`contents/${FILE_PATH}`));
    if (file.response.status === 404) {
      fileSha = null;
      budget = emptyBudget();
      return;
    }
    if (!file.response.ok || !file.body || typeof file.body.content !== "string") {
      throw new Error(errorForStatus(file.response.status));
    }

    try {
      budget = cleanBudget(JSON.parse(decodeBase64Utf8(file.body.content)));
    } catch {
      throw new Error(ERROR_GITHUB);
    }
    fileSha = typeof file.body.sha === "string" ? file.body.sha : null;
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function makeNumberInput(labelText, value, name) {
    const label = node("label", "", labelText);
    const input = node("input");
    input.name = name;
    input.type = "number";
    input.min = "0";
    input.step = "0.01";
    input.inputMode = "decimal";
    input.value = String(value);
    label.append(input);
    return { label, input };
  }

  function sar(value) {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: "SAR",
      maximumFractionDigits: 2,
    }).format(value);
  }

  function spentTotal() {
    return budget.cats.reduce(
      (sum, category) => sum + category.items.reduce((categorySum, item) => categorySum + item.amount, 0),
      0,
    );
  }

  function setStatus(message, isError = false) {
    statusMessage = message;
    statusError = isError;
    const status = appRoot.querySelector(".status");
    if (!status) return;
    status.textContent = saving || pendingSave ? "Saving…" : message;
    status.classList.toggle("negative", !saving && !pendingSave && isError);
  }

  function makeDonut(spent, total) {
    const wrapper = node("div", "donut-wrap");
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "donut");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${sar(spent)} spent of ${sar(total)}`);

    const track = document.createElementNS(SVG_NS, "circle");
    track.setAttribute("class", "donut-track");
    track.setAttribute("cx", "50");
    track.setAttribute("cy", "50");
    track.setAttribute("r", "39");

    const value = document.createElementNS(SVG_NS, "circle");
    const isOver = spent > total;
    const circumference = 2 * Math.PI * 39;
    const ratio = total > 0 ? Math.min(spent / total, 1) : (spent > 0 ? 1 : 0);
    value.setAttribute("class", `donut-value${isOver ? " negative" : ""}`);
    value.setAttribute("cx", "50");
    value.setAttribute("cy", "50");
    value.setAttribute("r", "39");
    value.setAttribute("stroke-dasharray", String(circumference));
    value.setAttribute("stroke-dashoffset", String(circumference * (1 - ratio)));
    svg.append(track, value);

    const center = node("div", "donut-center");
    const amountLeft = total - spent;
    const amount = node("strong", isOver ? "negative" : "", sar(Math.abs(amountLeft)));
    const caption = node("span", isOver ? "negative" : "", isOver ? "Over by" : "Left");
    center.append(amount, caption);
    wrapper.append(svg, center);
    return wrapper;
  }

  function renderSummaryCard(labelText, value, editor) {
    const card = node("div", "summary-card");
    card.append(node("span", "summary-label", labelText));
    if (editor && labelText === "Total") {
      const edit = node("label", "total-edit");
      edit.setAttribute("aria-label", "Total budget in SAR");
      const input = node("input");
      input.type = "number";
      input.min = "0";
      input.step = "0.01";
      input.inputMode = "decimal";
      input.value = String(budget.total);
      input.setAttribute("aria-label", "Total budget in SAR");
      input.addEventListener("change", () => {
        budget.total = cleanAmount(input.value);
        scheduleSave();
        render();
      });
      edit.append(input);
      card.append(edit);
    } else {
      card.append(node("strong", `summary-value${labelText === "Left" && value < 0 ? " negative" : ""}`, sar(value)));
    }
    return card;
  }

  function renderCategory(category, index, editor) {
    const details = node("details", "category");
    details.open = expandedCategory === index;
    details.addEventListener("toggle", () => {
      if (details.open) expandedCategory = index;
      else if (expandedCategory === index) expandedCategory = null;
    });

    const summary = node("summary", "category-summary");
    const header = node("div", "category-header");
    header.append(
      node("span", "category-name", category.name || "Unnamed category"),
      node("span", "category-budget", `${sar(category.budget)} budget`),
    );
    const spent = category.items.reduce((sum, item) => sum + item.amount, 0);
    const remaining = category.budget - spent;
    const numbers = node("div", "category-numbers");
    numbers.append(
      node("strong", "", `${sar(spent)} spent`),
      node("span", remaining < 0 ? "negative" : "", remaining < 0
        ? `${sar(Math.abs(remaining))} over`
        : `${sar(remaining)} left`),
    );
    const progressTrack = node("div", "progress-track");
    const progress = node("div", `progress-value${remaining < 0 ? " negative" : ""}`);
    const ratio = category.budget > 0 ? Math.min(spent / category.budget, 1) : (spent > 0 ? 1 : 0);
    progress.style.width = `${ratio * 100}%`;
    progressTrack.append(progress);
    summary.append(header, numbers, progressTrack);
    details.append(summary);

    const list = node("ul", "expense-list");
    if (category.items.length === 0) {
      list.append(node("li", "subtle", "No expenses yet"));
    } else {
      category.items.forEach((item, itemIndex) => {
        const expense = node("li", "expense");
        expense.append(
          node("span", "expense-name", item.name),
          node("span", "expense-amount", sar(item.amount)),
        );
        if (editor) {
          const remove = node("button", "expense-delete", "Delete");
          remove.type = "button";
          remove.setAttribute("aria-label", `Delete expense ${item.name}`);
          remove.addEventListener("click", () => {
            budget.cats[index].items.splice(itemIndex, 1);
            expandedCategory = index;
            scheduleSave();
            render();
          });
          expense.append(remove);
        }
        list.append(expense);
      });
    }
    details.append(list);

    if (editor) {
      const tools = node("div", "editor-tools");
      const expenseForm = node("form", "editor-form");
      expenseForm.append(node("label", "", "Add expense"));
      const expenseName = node("input");
      expenseName.name = "expense-name";
      expenseName.type = "text";
      expenseName.maxLength = 80;
      expenseName.placeholder = "Name";
      expenseName.required = true;
      expenseName.setAttribute("aria-label", "Expense name");
      const expenseAmount = node("input");
      expenseAmount.name = "expense-amount";
      expenseAmount.type = "number";
      expenseAmount.min = "0";
      expenseAmount.step = "0.01";
      expenseAmount.inputMode = "decimal";
      expenseAmount.placeholder = "Amount";
      expenseAmount.required = true;
      expenseAmount.setAttribute("aria-label", "Expense amount in SAR");
      const addExpense = node("button", "", "Add expense");
      addExpense.type = "submit";
      expenseForm.append(expenseName, expenseAmount, addExpense);
      expenseForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const name = cleanName(expenseName.value.trim());
        const amount = Number(expenseAmount.value);
        if (!name || !Number.isFinite(amount) || amount < 0) return;
        budget.cats[index].items.push({ name, amount });
        expandedCategory = index;
        scheduleSave();
        render();
      });

      const budgetForm = node("form", "editor-form");
      budgetForm.append(node("label", "", "Change category budget"));
      const categoryBudget = node("input");
      categoryBudget.type = "number";
      categoryBudget.min = "0";
      categoryBudget.step = "0.01";
      categoryBudget.inputMode = "decimal";
      categoryBudget.value = String(category.budget);
      categoryBudget.required = true;
      categoryBudget.setAttribute("aria-label", `Budget for ${category.name}`);
      const saveBudgetButton = node("button", "", "Update budget");
      saveBudgetButton.type = "submit";
      budgetForm.append(categoryBudget, saveBudgetButton);
      budgetForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const amount = Number(categoryBudget.value);
        if (!Number.isFinite(amount) || amount < 0) return;
        budget.cats[index].budget = amount;
        expandedCategory = index;
        scheduleSave();
        render();
      });

      const actions = node("div", "category-actions");
      const deleteCategory = node("button", "delete-button", "Delete category");
      deleteCategory.type = "button";
      deleteCategory.addEventListener("click", () => {
        if (!window.confirm("Delete this category and all its expenses?")) return;
        budget.cats.splice(index, 1);
        expandedCategory = null;
        scheduleSave();
        render();
      });
      actions.append(deleteCategory);
      tools.append(expenseForm, budgetForm, actions);
      details.append(tools);
    }
    return details;
  }

  function render() {
    const editor = config.role === "editor";
    const spent = spentTotal();
    const left = budget.total - spent;
    const topbar = node("header", "topbar");
    const topbarLeft = node("div", "topbar-left");
    const topline = node("div", "topline");
    const title = node("h1", "", "Household budget");
    const status = node("span", `status${statusError && !saving && !pendingSave ? " negative" : ""}`,
      saving || pendingSave ? "Saving…" : statusMessage);
    const role = node("span", `role-pill${editor ? "" : " viewer"}`, editor ? "EDIT" : "VIEW ONLY");
    topline.append(title, role);
    topbarLeft.append(topline, status);
    topbar.append(topbarLeft);

    const donutCard = node("section", "donut-card");
    donutCard.append(makeDonut(spent, budget.total));
    const cards = node("div", "summary-cards");
    cards.append(
      renderSummaryCard("Total", budget.total, editor),
      renderSummaryCard("Spent", spent, false),
      renderSummaryCard("Left", left, false),
    );
    donutCard.append(cards);

    const heading = node("div", "section-heading");
    heading.append(node("h2", "", "Categories"));
    const list = node("div", "category-list");
    if (budget.cats.length === 0) {
      list.append(node("p", "muted", editor ? "Add a category to get started." : "No categories yet."));
    } else {
      budget.cats.forEach((category, index) => list.append(renderCategory(category, index, editor)));
    }

    appRoot.replaceChildren(topbar, donutCard, heading, list);

    if (editor) {
      const form = node("form", "editor-form");
      const categoryName = node("input");
      categoryName.type = "text";
      categoryName.name = "category-name";
      categoryName.maxLength = 80;
      categoryName.placeholder = "Category name";
      categoryName.required = true;
      categoryName.setAttribute("aria-label", "Category name");
      const categoryBudget = node("input");
      categoryBudget.type = "number";
      categoryBudget.name = "category-budget";
      categoryBudget.min = "0";
      categoryBudget.step = "0.01";
      categoryBudget.inputMode = "decimal";
      categoryBudget.placeholder = "Budget";
      categoryBudget.required = true;
      categoryBudget.setAttribute("aria-label", "Category budget in SAR");
      const addCategory = node("button", "", "Add category");
      addCategory.type = "submit";
      form.append(categoryName, categoryBudget, addCategory);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const name = cleanName(categoryName.value.trim());
        const amount = Number(categoryBudget.value);
        if (!name || !Number.isFinite(amount) || amount < 0) return;
        budget.cats.push({ name, budget: amount, items: [] });
        expandedCategory = budget.cats.length - 1;
        scheduleSave();
        render();
      });
      const addSection = node("section", "editor-tools");
      addSection.append(node("h2", "", "Add category"), form);
      appRoot.append(addSection);
    }

    const signOut = node("button", "sign-out", "Sign out of this device");
    signOut.type = "button";
    signOut.addEventListener("click", () => {
      localStorage.removeItem(CONFIG_KEY);
      window.location.reload();
    });
    appRoot.append(signOut);
  }

  async function saveRemote() {
    if (config.role !== "editor") return;
    if (saving) {
      pendingSave = true;
      if (!saveTimer) {
        saveTimer = setTimeout(() => {
          saveTimer = null;
          saveRemote();
        }, SAVE_DELAY);
      }
      return;
    }
    saving = true;
    pendingSave = false;
    setStatus("Saving…");
    const payload = JSON.stringify(budget, null, 2);

    async function put(sha) {
      const body = { message: "Update household budget", content: encodeBase64Utf8(payload) };
      if (sha) body.sha = sha;
      return request(apiUrl(`contents/${FILE_PATH}`), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    }

    try {
      let result = await put(fileSha);
      if (result.response.status === 409 || result.response.status === 422) {
        const latest = await request(apiUrl(`contents/${FILE_PATH}`));
        if (latest.response.status === 404) {
          fileSha = null;
        } else if (latest.response.ok && latest.body && typeof latest.body.sha === "string") {
          fileSha = latest.body.sha;
        } else {
          throw new Error(errorForStatus(latest.response.status));
        }
        result = await put(fileSha);
      }
      if (!result.response.ok) {
        throw new Error(errorForStatus(result.response.status));
      }
      fileSha = result.body && result.body.content && result.body.content.sha
        ? result.body.content.sha
        : fileSha;
      setStatus("Saved");
    } catch (error) {
      setStatus(`Not saved: ${error instanceof Error ? error.message : ERROR_GITHUB}`, true);
    } finally {
      saving = false;
      render();
      if (pendingSave) {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          saveTimer = null;
          saveRemote();
        }, SAVE_DELAY);
      }
    }
  }

  function scheduleSave() {
    pendingSave = true;
    setStatus("Saving…");
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveRemote();
    }, SAVE_DELAY);
  }

  async function connect(candidate) {
    config = candidate;
    try {
      await loadRemote();
      localStorage.setItem(CONFIG_KEY, JSON.stringify({
        repository: `${config.owner}/${config.repo}`,
        token: config.token,
        role: config.role,
      }));
      setup.remove();
      appRoot.hidden = false;
      render();
    } catch (error) {
      config = null;
      setupError.textContent = error instanceof Error ? error.message : ERROR_GITHUB;
      setupError.hidden = false;
    }
  }

  setupForm.addEventListener("submit", (event) => {
    event.preventDefault();
    setupError.hidden = true;
    const repository = setupForm.elements.repository.value.trim();
    const parts = repository.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      setupError.textContent = "Enter the repository as owner/name";
      setupError.hidden = false;
      return;
    }
    const token = setupForm.elements.token.value.trim();
    connect({
      owner: parts[0],
      repo: parts[1],
      token,
      role: setupForm.elements.role.value,
    });
  });

  async function refreshOnReturn() {
    if (!config || document.visibilityState === "hidden" || refreshInProgress || saving || saveTimer) return;
    refreshInProgress = true;
    try {
      await loadRemote();
      render();
    } catch (error) {
      setStatus(`Not saved: ${error instanceof Error ? error.message : ERROR_GITHUB}`, true);
    } finally {
      refreshInProgress = false;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshOnReturn();
  });
  window.addEventListener("pageshow", () => {
    if (config) refreshOnReturn();
  });

  if (config) {
    setup.remove();
    appRoot.hidden = false;
    loadRemote().then(render).catch((error) => {
      render();
      setStatus(`Not saved: ${error instanceof Error ? error.message : ERROR_GITHUB}`, true);
    });
  }
})();
