for (const form of document.querySelectorAll(".need-form")) {
  const button = form.querySelector("button");
  const status = form.querySelector('[role="status"]');
  let last, id;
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
    button.disabled = true;
    status.textContent = "提交中…";
    try {
      if (last !== content) id = crypto.randomUUID();
      last = content;
      const response = await fetch("/api/survey", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...answer })
      });
      if (!response.ok) throw new Error();
      form.reset();
      status.textContent = "试填成功！本次需求仅在预览期间暂存。";
    } catch {
      status.textContent = "没有收到提交回执，请稍后重试。";
    } finally { button.disabled = false; }
  };
}
