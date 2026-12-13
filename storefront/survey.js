(() => {
  "use strict";
  const byId = id => document.getElementById(id);
  const form = byId("survey-form");
  const fields = byId("survey-fields");
  const send = byId("send-survey");
  const status = byId("survey-status");
  const brand = byId("food-brand");
  const unknown = byId("brand-unknown");
  const awareness = [...form.querySelectorAll('[name="awareness"]')];
  const awarenessHelp = byId("awareness-help");
  const originalHint = awarenessHelp.textContent;
  const webCrypto = globalThis.crypto;
  let draft;
  let busy = false;
  let complete = false;

  function resetAwarenessError() {
    byId("q-awareness").removeAttribute("aria-invalid");
    awareness.forEach(input => input.removeAttribute("aria-invalid"));
    awarenessHelp.textContent = originalHint;
  }

  unknown.addEventListener("change", () => {
    brand.disabled = unknown.checked;
    byId("brand-help").textContent = unknown.checked ? "已选择不确定，无需填写品牌。" : "可填多个品牌，用顿号隔开。";
    brand.setCustomValidity("");
    brand.removeAttribute("aria-invalid");
  });
  brand.addEventListener("input", () => {
    brand.setCustomValidity("");
    brand.removeAttribute("aria-invalid");
  });

  for (const input of awareness) {
    input.addEventListener("change", () => {
      if (input.checked) {
        for (const other of awareness) {
          if (other !== input && (input.value === "none" || other.value === "none")) other.checked = false;
        }
      }
      resetAwarenessError();
    });
  }

  function message(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  function disableSubmission() {
    complete = true;
    fields.disabled = send.disabled = true;
    message("此页面无法提交。请从本机预览地址打开问卷。", true);
  }

  function createSubmissionId() {
    if (typeof webCrypto.randomUUID === "function") return webCrypto.randomUUID();
    // Plain HTTP may expose getRandomValues without exposing randomUUID.
    const bytes = webCrypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // UUID version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC variant
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function collect() {
    if (!unknown.checked && !brand.value.trim()) {
      brand.setAttribute("aria-invalid", "true");
      brand.setCustomValidity("请填写粮食品牌，或勾选不确定。");
      brand.reportValidity();
      return null;
    }
    const values = new FormData(form);
    const selected = values.getAll("awareness");
    if (!selected.length) {
      byId("q-awareness").setAttribute("aria-invalid", "true");
      awareness.forEach(input => input.setAttribute("aria-invalid", "true"));
      awarenessHelp.textContent = "请选至少一项，或选「以上都不知道」。";
      awareness[0].focus();
      return null;
    }
    return {
      pet: values.get("pet"),
      brand: unknown.checked ? "" : brand.value.trim(),
      brandUnknown: unknown.checked,
      awareness: selected,
      channel: values.get("channel"),
      suggestion: byId("suggestion").value.trim()
    };
  }

  function showReceipt() {
    complete = true;
    form.reset();
    draft = undefined;
    byId("questionnaire").hidden = true;
    const services = byId("receipt-services");
    const heading = document.createElement("h2");
    heading.textContent = "下次找我们";
    const info = document.createElement("p");
    info.textContent = "您可以在美团、淘宝闪购或京东外卖下单，也可以到店自助购买。我们还会准备随单赠礼。";
    services.replaceChildren(heading, info);
    byId("receipt").hidden = false;
    byId("receipt-heading").focus();
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || complete) return;
    if (!draft) {
      const answer = collect();
      if (!answer) return;
      try {
        draft = { id: createSubmissionId(), ...answer };
      } catch {
        disableSubmission();
        return;
      }
    }
    busy = true;
    // Preserve one answer + one ID after an ambiguous failure, including a lost response.
    fields.disabled = true;
    send.disabled = true;
    form.setAttribute("aria-busy", "true");
    send.textContent = "正在提交…";
    message("正在发送这份问卷。");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch("/api/survey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
        signal: controller.signal,
        credentials: "omit",
        cache: "no-store",
        redirect: "error"
      });
      if (response.status === 400) {
        // The server checks the whole payload before accepting it; editing is safe here.
        draft = undefined;
        fields.disabled = false;
        send.textContent = "提交问卷";
        message("这份答案未通过检查。请检查选择项和字数后再提交。", true);
        status.focus();
        return;
      }
      if (response.status === 409) {
        complete = true;
        send.textContent = "无法再次提交";
        message("这次试填已存在不同的答案，请不要重复提交。", true);
        status.focus();
        return;
      }
      if (!response.ok || (await response.json()).ok !== true) throw new Error("Preview request incomplete");
      showReceipt();
    } catch {
      send.textContent = "重试提交";
      message("未收到提交回执，答案仍保留。可以重试发送同一份问卷，不会重复计入。", true);
      status.focus();
    } finally {
      clearTimeout(timer);
      busy = false;
      form.removeAttribute("aria-busy");
      send.disabled = complete;
    }
  });

  if (typeof webCrypto?.randomUUID === "function" || typeof webCrypto?.getRandomValues === "function") {
    fields.disabled = send.disabled = false;
    // Browsers may restore field values on Back.
    brand.disabled = unknown.checked;
  } else {
    disableSubmission();
  }
})();
