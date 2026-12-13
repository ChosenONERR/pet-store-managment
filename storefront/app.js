(function () {
  "use strict";
  const { categories, products, searchProducts, variantsFor, snapshotDate } = globalThis.StorefrontCatalog;
  const byId = id => document.getElementById(id);
  const query = byId("query");
  const clear = byId("clear");
  const list = byId("items");
  const pagination = byId("pagination");
  const previousPage = byId("previous-page");
  const nextPage = byId("next-page");
  const resultsTitle = byId("results-title");
  resultsTitle.tabIndex = -1;
  const inStock = byId("in-stock");
  const dialog = byId("detail");
  const gallery = byId("detail-gallery");
  const galleryControls = byId("detail-gallery-controls");
  const photo = byId("detail-photo");
  const photoError = byId("detail-photo-error");
  const previousPhoto = byId("detail-photo-prev");
  const nextPhoto = byId("detail-photo-next");
  const priceFormat = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
  let category = "全部";
  let opener;
  let result = [];
  let currentPage = 1;
  let photos = [];
  let photoIndex = 0;
  let photoName = "";
  const pageSize = 30;
  const batchDate = snapshotDate && snapshotDate.split("-").map(Number);
  const dateText = batchDate ? `${batchDate[1]} 月 ${batchDate[2]} 日批次` : "12 月 7 日凌晨";
  if (batchDate) {
    document.body.classList.add("full-preview");
    byId("preview-tag").textContent = "全店本地预览";
  }

  const shelfText = p => p.shelf ? `${p.shelf}号架` : "位置待确认";
  const stockText = p => p.inStock === true ? "有货" : p.inStock === false ? "缺货" : "库存待确认";
  const priceText = p => p.price === null ? "价格待确认" : priceFormat.format(p.price);
  const priceType = p => p.priceKind === "regular" ? "原价快照" : p.priceKind === "snapshot" ? "折扣参考价" : "";
  function illustration(product) {
    if (product.code === "5023") return "pad";
    if (product.code === "4157") return "spray";
    if (product.name.endsWith("猫罐")) return "can";
    if (product.category.endsWith("零食")) return "treat";
    if (["狗粮", "猫粮", "猫砂"].includes(product.category)) return "grain";
    return "box";
  }
  const buttons = categories.map(name => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "filter";
    button.textContent = name;
    button.addEventListener("click", () => { category = name; render(); });
    byId("categories").append(button);
    return button;
  });

  const localPhoto = value => typeof value === "string" && /^data:image\/(?:webp|jpeg|png);base64,/u.test(value);
  function showPhoto(index) {
    if (index < 0 || index >= photos.length) return;
    photoIndex = index;
    photo.alt = `${photoName} · 商品图 ${index + 1}`;
    photo.hidden = false;
    photoError.hidden = true;
    photo.onerror = () => { photo.hidden = true; photoError.hidden = false; };
    photo.src = photos[index];
    byId("detail-photo-count").textContent = `${index + 1} / ${photos.length}`;
    // Preserve keyboard navigation when a control becomes disabled on the last image.
    const activeControl = document.activeElement;
    previousPhoto.disabled = index === 0;
    nextPhoto.disabled = index === photos.length - 1;
    if (previousPhoto.disabled && activeControl === previousPhoto && !nextPhoto.disabled) nextPhoto.focus();
    if (nextPhoto.disabled && activeControl === nextPhoto && !previousPhoto.disabled) previousPhoto.focus();
  }
  previousPhoto.addEventListener("click", () => showPhoto(photoIndex - 1));
  nextPhoto.addEventListener("click", () => showPhoto(photoIndex + 1));

  function showVariant(p) {
    byId("detail-spec").textContent = p.spec || "规格待核对";
    photos = Array.isArray(p.gallery) ? p.gallery.filter(localPhoto) : [];
    if (!photos.length && localPhoto(p.photo)) photos = [p.photo];
    photoName = p.name;
    gallery.hidden = !photos.length;
    galleryControls.hidden = photos.length < 2;
    if (photos.length) showPhoto(0);
    else photo.removeAttribute("src");
    byId("detail-shelf").textContent = [
      p.code ? `货号 ${p.code}。` : "没有已核实的四位货号。",
      p.shelf ? shelfText(p) : "位置待确认，请询问店主。"
    ].join("");
    const related = p.groupId ? [] : products.filter(x => x.singleAlternativeId === p.id);
    const isTier = Number.isInteger(p.minimum) && p.minimum > 1;
    byId("detail-price-label").textContent = isTier ? "起购价" : "买一个的价格";
    const priceNote = p.priceNote || (p.price === null ? "价格待确认，请询问店主。" : p.priceKind === "regular"
      ? `${priceText(p)}。导出时没有营销价，显示当时的美团原价。`
      : `${priceText(p)}。这是导出时的折扣参考价，当前活动和单买条件待核对。`);
    const tierText = p.offer && isTier
      ? `${p.minimum}${p.offer.unit}起购，每${p.offer.unit} ${priceFormat.format(p.offer.unitPrice)}，起购合计 ${priceFormat.format(p.offer.minimumTotal)}（美团价格快照）。`
      : isTier ? `${p.minimum} 个销售单位起购，价格待核实。` : null;
    byId("detail-price").textContent = (tierText || priceNote) + (related.length ? `另有 ${related.length} 个批量档，不采用批量价。` : "");
    byId("detail-stock").textContent = `${stockText(p)}（${dateText}的导出记录）`;
  }
  function showDetails(p, button) {
    opener = button;
    byId("detail-title").textContent = p.name;
    const variants = variantsFor(p);
    const selected = variants.find(x => x.id === p.matchedVariantId) ?? variants[0];
    byId("detail-variants").hidden = variants.length < 2;
    const options = variants.map(item => {
      const option = document.createElement("button");
      option.type = "button";
      option.textContent = item.spec || (item.minimum === 1 ? "单买" : `货号 ${item.code ?? "待确认"}`);
      option.setAttribute("aria-pressed", String(item.id === selected.id));
      option.addEventListener("click", () => {
        options.forEach(o => o.setAttribute("aria-pressed", String(o === option)));
        showVariant(item);
      });
      return option;
    });
    byId("detail-variant-options").replaceChildren(...options);
    showVariant(selected);
    dialog.showModal();
  }

  function render() {
    result = searchProducts(query.value, category, inStock.checked);
    currentPage = 1;
    buttons.forEach(button => button.setAttribute("aria-pressed", String(button.textContent === category)));
    clear.hidden = !query.value;
    byId("empty").hidden = !!result.length;
    renderPage();
  }

  function renderPage() {
    const start = (currentPage - 1) * pageSize;
    const pages = Math.ceil(result.length / pageSize);
    const rows = result.slice(start, start + pageSize).map(p => {
      const row = byId("item-template").content.firstElementChild.cloneNode(true);
      row.querySelector("h3").textContent = p.name;
      row.querySelector(".spec").textContent = p.spec;
      row.querySelector(".spec").hidden = !p.spec;
      row.querySelector(".code").textContent = p.code ? p.code : "货号待确认";
      row.querySelector(".code").classList.toggle("code-missing", !p.code);
      row.querySelector(".shelf span").textContent = shelfText(p);
      row.querySelector(".thumb").dataset.kind = illustration(p);
      row.querySelector(".thumb use").setAttribute("href", `#i-${illustration(p)}`);
      if (localPhoto(p.photo)) {
        const thumb = row.querySelector(".thumb");
        const icon = thumb.querySelector("svg");
        const img = document.createElement("img");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.addEventListener("error", () => { img.remove(); icon.hidden = false; }, { once: true });
        icon.hidden = true;
        img.src = p.photo;
        thumb.append(img);
      }
      const variants = variantsFor(p);
      const hasStock = variants.some(item => item.inStock === true);
      row.querySelector(".availability").textContent = hasStock && variants.some(item => item.inStock !== true) ? "部分规格有货" : stockText(p);
      row.querySelector(".availability").classList.toggle("sold-out", !hasStock);
      row.querySelector(".price").textContent = priceText(p);
      row.querySelector(".price").classList.toggle("unverified", p.price === null);
      row.querySelector(".price-type").textContent = priceType(p);
      row.querySelector(".price-type").hidden = !priceType(p);
      const detail = row.querySelector(".details");
      detail.setAttribute("aria-label", `查看${p.name}详情`);
      if (variants.length > 1) detail.querySelector("span").textContent = `${variants.length} 个规格`;
      detail.addEventListener("click", () => showDetails(p, detail));
      return row;
    });
    list.replaceChildren(...rows);
    pagination.hidden = pages < 2;
    previousPage.disabled = currentPage === 1;
    nextPage.disabled = currentPage >= pages;
    byId("page-number").textContent = `第 ${currentPage} / ${pages} 页`;
    const count = byId("result-count");
    const countText = pages < 2 ? `${result.length} 个结果` : `${result.length} 个结果 · 第 ${currentPage} / ${pages} 页`;
    if (count.textContent !== countText) count.textContent = countText;
  }
  function turnPage(offset) {
    const page = currentPage + offset;
    if (page < 1 || page > Math.ceil(result.length / pageSize)) return;
    currentPage = page;
    renderPage();
    resultsTitle.focus({ preventScroll: true });
    resultsTitle.scrollIntoView({ block: "start" });
  }
  previousPage.addEventListener("click", () => turnPage(-1));
  nextPage.addEventListener("click", () => turnPage(1));
  query.addEventListener("input", event => { if (!event.isComposing) render(); });
  query.addEventListener("compositionend", render);
  byId("search-form").addEventListener("submit", event => { event.preventDefault(); render(); });
  clear.addEventListener("click", () => { query.value = ""; render(); query.focus({ preventScroll: true }); });
  inStock.addEventListener("change", render);
  byId("reset").addEventListener("click", () => {
    query.value = ""; category = "全部"; inStock.checked = false; render(); query.focus();
  });
  dialog.addEventListener("close", () => { if (opener?.isConnected) opener.focus({ preventScroll: true }); });
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
  render();
}());
