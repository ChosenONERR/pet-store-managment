for (const form of document.querySelectorAll(".need-form")) {
  const button = form.querySelector("button");
  const status = form.querySelector('[role="status"]');
  let last, id;
  let revision = 0;
  const changed = () => { revision++; status.textContent = ""; };
  form.addEventListener("input", changed);
  form.addEventListener("reset", changed);
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    const fields = new FormData(form);
    const answer = {
      kind: form.id,
      pets: fields.getAll("pets"), goods: fields.getAll("goods"),
      brand: (fields.get("brand") ?? "").trim(), wish: fields.get("wish").trim(),
      priority: fields.get("priority") || ""
    };
    if (!answer.wish && !answer.brand && !answer.priority && !answer.goods.length && !answer.pets.length) {
      status.textContent = "至少填一项，告诉我们您的想法。";
      return;
    }
    const content = JSON.stringify(answer);
    const submitted = revision;
    button.disabled = true;
    status.textContent = "提交中…";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      if (last !== content) id = crypto.randomUUID();
      last = content;
      const response = await fetch("/api/survey", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...answer }), signal: controller.signal
      });
      if (revision !== submitted) return;
      if (response.status === 422) {
        status.textContent = "请去掉手机号、微信号或邮箱，只填写商品需求。";
        return;
      }
      if (response.status === 409) {
        status.textContent = "这次填写已提交过，请核对内容。";
        return;
      }
      if (![200, 201].includes(response.status) || (await response.json())?.ok !== true) throw new Error();
      if (revision !== submitted) return;
      form.reset();
      status.textContent = "试填成功！本次预览只保留统计，不保存文字原文。";
    } catch {
      if (revision === submitted) status.textContent = "未收到回执，内容已保留，请重试。";
    } finally {
      clearTimeout(timer);
      button.disabled = false;
    }
  };
}
