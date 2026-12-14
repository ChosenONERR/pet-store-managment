import { createCart } from "./cart.js";
import "./needs.js";
(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const search = $("search-form");
  const query = $("query");
  const clear = $("clear-query");
  const categories = $("categories");
  const items = $("items");
  const resultsTitle = $("results-title");
  const listMessage = $("list-message");
  const resultCount = $("result-count");
  const retry = $("retry-list");
  const reset = $("reset-filters");
  const money = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
  const scalar = value => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  const idOf = value => scalar(value);
  const element = (tag, css, value) => {
    const node = document.createElement(tag);
    if (css) node.className = css;
    if (value !== undefined) node.textContent = value;
    return node;
  };
  const button = (css, label) => {
    const node = element("button", css, label);
    node.type = "button";
    return node;
  };

  function localImage(value) {
    if (typeof value !== "string" || !value.trim()) return "";
    try {
      const url = new URL(value, location.href);
      if (url.origin === location.origin && /^https?:$/u.test(url.protocol) && !url.username && !url.password) {
        return url.href;
      }
    } catch { /* An invalid or remote URL uses the fallback artwork. */ }
    return "";
  }

  async function getJson(url, signal) {
    const response = await fetch(url, { signal, headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("Request failed");
    return response.json();
  }

  function formatPrice(value) {
    const raw = scalar(value);
    const amount = Number(raw);
    return raw && Number.isFinite(amount) && amount >= 0 ? money.format(amount) : "";
  }

  function putPrice(parent, product, showComparison) {
    const original = formatPrice(product.originalPrice);
    const discount = formatPrice(product.discountPrice);
    const labels = [];
    if (discount || original) {
      labels.push(element("span", "price-sale", discount || original),
        element("span", "price-tag", product.stripsPerBox ? "每条到手价" : product.minimum ? "每件到手价" : "到手价"));
      if (discount && original && showComparison) labels.push(element("del", "price-original", original));
      if (product.minimum) labels.push(element("span", "minimum", product.boxLabel || product.minimum + " 件起购"));
    } else labels.push(element("span", "price-missing", "价格待确认"));
    parent.replaceChildren(...labels);
  }

  const shelfText = value => {
    const shelf = scalar(value);
    return /^\d+$/u.test(shelf) ? `${shelf}号架` : shelf;
  };
  const fallbackPaths = {
    cat: "M7 19 8 7l8 6a21 21 0 0 1 8 0l8-6 1 12c7 11-4 15-13 15S0 30 7 19Zm7 4h1m10 0h1m-8 4 2 2 2-2",
    dog: "M9 16C4 14 4 25 9 27l4-2m18-9c5-2 5 9 0 11l-4-2M10 18q0-8 10-8t10 8l-2 11q-2 4-8 4t-8-4Zm5 3h1m8 0h1m-8 5 3 2 3-2",
    care: "M15 13h10l4 6v13H11V19Zm2 0V7h6v6m-8 11h10m-5-5v10",
    parcel: "m8 13 12-5 12 5v15l-12 5-12-5Zm0 0 12 5 12-5m-12 5v15m-6-22 12 5v5"
  };

  function thumbnail(product) {
    const label = scalar(product.category) || scalar(product.name);
    const kind = /清洁|护理|消毒|洗护/u.test(label) ? "care"
      : /猫/u.test(label) ? "cat" : /狗|犬/u.test(label) ? "dog" : "parcel";
    const thumb = element("span", "thumb");
    thumb.dataset.kind = kind;
    thumb.setAttribute("aria-hidden", "true");
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 40 40");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", fallbackPaths[kind]);
    svg.append(path);
    thumb.append(svg);
    const src = localImage(product.thumb);
    if (src) {
      const img = element("img");
      img.alt = "";
      img.width = 80;
      img.height = 80;
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", () => img.remove(), { once: true });
      img.src = src;
      thumb.append(img);
    }
    return thumb;
  }

  function productRow(product) {
    const row = element("li");
    const open = button("product-row");
    open.setAttribute("aria-haspopup", "dialog");
    const copy = element("span", "row-copy");
    const name = element("span", "row-name", scalar(product.name) || "商品");
    const spec = scalar(product.spec);
    const variantCount = Number(product.variantCount);
    const code = scalar(product.code);
    const shelf = shelfText(product.shelf);
    const stock = product.inStock === true ? "in" : product.inStock === false ? "out" : "unknown";
    const available = element("span", "row-availability", product.shortStock ? "库存不足起购量" :
      { in: "有货", out: "缺货", unknown: "库存待确认" }[stock]);
    available.dataset.stock = stock;
    const meta = element("span", "row-meta");
    meta.append(element("span", "", code ? `货号 ${code}` : "货号待确认"),
      element("span", "", shelf || "货架待确认"), available);
    const price = element("span", "price-line");
    putPrice(price, product, true);
    copy.append(name);
    const specText = [spec, variantCount > 1 ? `${variantCount}种规格` : ""].filter(Boolean).join(" · ");
    copy.append(element("span", "row-spec", specText));
    copy.append(meta, price);
    open.append(thumbnail(product), copy);
    open.addEventListener("click", () => openDetail(product, open));
    row.append(open);
    const choose = variantCount > 1;
    if (choose || product.inStock && !product.shortStock && (product.originalPrice || product.discountPrice)) {
      const add = button("add" + (choose ? " choose" : ""), choose ? "选规格" : "+");
      add.setAttribute("aria-label", (choose ? "选择规格 " : "加入购物车 ") + product.name);
      add.onclick = () => choose ? openDetail(product, add) : cart.add(product.id);
      row.append(add);
    }
    return row;
  }

  const cart = createCart({ element, button, thumbnail });

  function ask(text = "") {
    const form = $("quick");
    form.reset();
    form.elements.wish.value = text.slice(0, 200);
    form.querySelector('[role="status"]').textContent = "";
    $("request").showModal();
    form.elements.wish.focus();
  }

  async function popular() {
    const status = $("hot-message");
    try {
      const data = await getJson("/api/catalog?mode=hot");
      $("picks").replaceChildren(...data.items.slice(0, 4).map(productRow));
      status.hidden = data.items.length > 0;
      status.textContent = "暂无热销商品，试试全部商品。";
    } catch {
      const retry = button("quiet-button", "加载失败，点此重试");
      retry.onclick = popular;
      status.replaceChildren(retry);
    }
  }

  function initBrowse() {
    const params = new URLSearchParams(location.search);
    query.value = (params.get("q") || "").trim().slice(0, query.maxLength);
    const end = $("end");
    let category = params.get("category") || "";
    let subcategory = params.get("subcategory") || "";
    let q, offset, controller, timer, delayed, frame, selected;
    const buttons = new Map([["", categories.firstElementChild]]);
    const sections = [];

    function section(name, children) {
      const heading = element("li", "section-title");
      heading.append(element("h3", "", name));
      heading.dataset.section = name;
      if (children?.length) {
        const rail = element("div", "subcategories");
        rail.setAttribute("role", "group");
        rail.setAttribute("aria-label", name + "细分分类");
        const options = children.includes(subcategory)
          ? [subcategory, ...children.filter(child => child !== subcategory)] : children;
        for (const label of ["", ...options]) {
          const option = button("sub-option", label || "全部");
          option.setAttribute("aria-pressed", String(subcategory === label));
          option.onclick = () => restart(name, 0, label);
          rail.append(option);
        }
        heading.append(rail);
      }
      sections.push(heading);
      items.append(heading);
    }

    function highlight(key) {
      if (selected === key) return;
      selected = key;
      for (const [name, node] of buttons) node.setAttribute("aria-pressed", String(name === key));
      const current = buttons.get(key);
      if (current) {
        const rect = current.getBoundingClientRect();
        const rail = categories.getBoundingClientRect();
        if (rect.bottom > rail.bottom) categories.scrollTop += rect.bottom - rail.bottom;
        if (rect.top < rail.top) categories.scrollTop -= rail.top - rect.top;
      }
    }

    function trackScroll() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = document.querySelector(".catalog-header").getBoundingClientRect().bottom;
        if (!q && sections.length) {
          let current = category;
          for (const heading of sections) {
            if (heading.getBoundingClientRect().top > top + 44) break;
            current = heading.dataset.section;
          }
          highlight(current);
        }
        if (offset !== null && !controller && !delayed && retry.hidden &&
          end.getBoundingClientRect().top < window.innerHeight + 180) void load();
      });
    }

    async function load() {
      if (controller || offset === null) return;
      const active = new AbortController();
      controller = active;
      retry.hidden = true;
      end.textContent = offset ? "加载中…" : "";
      items.setAttribute("aria-busy", "true");
      try {
        const args = new URLSearchParams({ offset, category, q });
        if (!q && subcategory) args.set("subcategory", subcategory);
        if (!q) args.set("mode", "browse");
        const data = await getJson("/api/catalog?" + args, active.signal);
        if (active.signal.aborted) return;
        if (!Array.isArray(data.items) || !Array.isArray(data.categories) ||
          (data.nextOffset !== null && !(Number.isSafeInteger(data.nextOffset) && data.nextOffset > offset)))
          throw new Error("Invalid page");
        for (const name of data.categories) {
          if (buttons.has(name)) continue;
          const node = button("category-button", name);
          node.dataset.category = name;
          node.setAttribute("aria-pressed", String(name === selected));
          buttons.set(name, node);
          categories.append(node);
        }
        if (!offset && !q && data.selected !== undefined) {
          category = data.selected;
          highlight(category);
        }
        resultCount.textContent = (!q && !subcategory ? "全店 " : "共 ") + data.total + " 件";
        for (const product of data.items) {
          const name = subcategory ? category : product.category;
          if (!q && sections.at(-1)?.dataset.section !== name) section(name, data.children?.[name]);
          items.append(productRow(product));
        }
        offset = data.nextOffset;
        listMessage.hidden = !!data.total;
        if (!data.total) reset.hidden = false;
        listMessage.textContent = "没有找到相关商品，换个关键词，或者告诉我们您想买什么。";
        end.textContent = offset === null && data.total ? "已经到底啦" : "";
        if (!data.total && q) {
          const request = button("gold-button", "想要「" + q.slice(0, 15) + "」");
          request.onclick = () => ask(q);
          end.append(request);
        }
        trackScroll();
      } catch {
        if (active.signal.aborted) return;
        listMessage.hidden = true;
        end.textContent = "加载失败，请重试";
        retry.hidden = false;
      } finally {
        if (controller === active) {
          controller = null;
          items.setAttribute("aria-busy", "false");
        }
      }
    }

    function restart(nextCategory, delay = 0, child = "") {
      controller?.abort();
      controller = null;
      clearTimeout(timer);
      q = query.value.trim();
      category = nextCategory;
      subcategory = q ? "" : child;
      clear.hidden = !query.value;
      reset.hidden = !q;
      retry.hidden = true;
      offset = 0;
      sections.length = 0;
      items.replaceChildren();
      listMessage.hidden = false;
      listMessage.textContent = "正在加载商品…";
      resultCount.textContent = end.textContent = "";
      resultsTitle.textContent = q ? "搜索结果" : subcategory ? "分类商品" : "全部商品";
      const next = new URLSearchParams();
      if (q) next.set("q", q);
      if (category) next.set("category", category);
      if (subcategory) next.set("subcategory", subcategory);
      history.replaceState(null, "", "/catalog" + (next.size ? "?" + next : ""));
      window.scrollTo(0, 0);
      highlight(category);
      delayed = delay > 0;
      if (delayed) timer = setTimeout(() => { delayed = false; void load(); }, delay);
      else void load();
    }
    $("ask").onclick = () => ask(query.value.trim());
    retry.onclick = load;
    search.onsubmit = event => { event.preventDefault(); restart(""); };
    query.oninput = event => { if (!event.isComposing) restart("", 180); };
    query.addEventListener("compositionend", () => restart("", 180));
    clear.onclick = reset.onclick = () => { query.value = ""; restart(""); query.focus({ preventScroll: true }); };
    categories.onclick = event => {
      const node = event.target.closest("[data-category]");
      if (node) restart(node.dataset.category);
    };
    window.addEventListener("scroll", trackScroll, { passive: true });
    window.addEventListener("resize", trackScroll);
    restart(category, 0, subcategory);
  }

  const detail = $("detail");
  const detailTitle = $("detail-title");
  const detailMessage = $("detail-message");
  const detailBody = $("detail-body");
  const detailRetry = $("retry-detail");
  const detailVariants = $("variants");
  const variantsField = $("variant-field");
  const gallery = $("gallery");
  const galleryFrame = $("gallery-frame");
  const galleryControls = $("gallery-controls");
  const photoMessage = $("photo-message");
  const photoCount = $("photo-count");
  const prev = $("photo-prev");
  const next = $("photo-next");
  let opener;
  let detailController;
  let selectedId;
  let photos = [];
  let photoIndex = 0;
  let photo;
  let gesture;
  const knownVariants = new Map();

  function resetPhoto() {
    photo?.remove();
    photo = null;
    gallery.hidden = true;
    photos = [];
  }

  function showPhoto(index) {
    if (!detail.open || index < 0 || index >= photos.length) return;
    photoIndex = index;
    photo?.remove();
    const img = element("img");
    photo = img;
    img.alt = `${detailTitle.textContent} · 商品图 ${index + 1}`;
    img.width = 400;
    img.height = 300;
    img.decoding = "async";
    img.hidden = true;
    photoMessage.hidden = false;
    photoMessage.textContent = "正在加载图片…";
    img.addEventListener("load", () => {
      if (photo !== img) return;
      photoMessage.hidden = true;
      img.hidden = false;
    }, { once: true });
    img.addEventListener("error", () => {
      if (photo !== img) return;
      photoMessage.textContent = "这张图片暂时无法加载。";
    }, { once: true });
    galleryFrame.append(img);
    img.src = photos[index];
    photoCount.textContent = `${index + 1} / ${photos.length}`;
    const active = document.activeElement;
    prev.disabled = index === 0;
    next.disabled = index === photos.length - 1;
    if (active === prev && prev.disabled && !next.disabled) next.focus({ preventScroll: true });
    if (active === next && next.disabled && !prev.disabled) prev.focus({ preventScroll: true });
  }

  function selectButtons() {
    for (const node of detailVariants.children) {
      node.setAttribute("aria-pressed", String(node.dataset.variant === selectedId));
    }
  }

  function updateVariants(data) {
    const options = Array.isArray(data.variants) ? data.variants : [];
    for (const variant of [...options, data]) {
      const id = idOf(variant.id);
      const spec = scalar(variant.spec);
      if (id && spec) knownVariants.set(id, spec);
    }
    if (knownVariants.size < 2) return;
    variantsField.hidden = false;
    for (const [id, spec] of knownVariants) {
      let choice = Array.from(detailVariants.children).find(node => node.dataset.variant === id);
      if (!choice) {
        choice = button("", spec);
        choice.dataset.variant = id;
        choice.addEventListener("click", () => { if (id !== selectedId) void loadDetail(id); });
        detailVariants.append(choice);
      }
      choice.textContent = spec;
      choice.title = spec;
    }
    selectButtons();
  }

  async function loadDetail(id) {
    detailController?.abort();
    const controller = new AbortController();
    detailController = controller;
    const { signal } = controller;
    selectedId = id;
    selectButtons();
    resetPhoto();
    detail.dataset.state = "loading";
    detailBody.hidden = true;
    detailRetry.hidden = true;
    detailMessage.hidden = false;
    detailMessage.textContent = "正在加载商品详情…";
    try {
      const data = await getJson(`/api/product/${encodeURIComponent(id)}`, signal);
      if (!detail.open || signal.aborted) return;
      if (!data || idOf(data.id) !== id) throw new Error("Invalid product response");
      if (scalar(data.name)) detailTitle.textContent = scalar(data.name);
      updateVariants(data);
      $("detail-spec").textContent = scalar(data.spec) || "待确认";
      $("detail-code").textContent = scalar(data.code) || "待确认";
      $("detail-shelf").textContent = shelfText(data.shelf) || "待确认";
      const stockUnit = data.stripsPerBox ? "条" : "件";
      $("detail-quantity").textContent = !Number.isSafeInteger(data.quantity) || data.quantity < 0
        ? "数量待确认" : data.quantity === 0 ? `缺货（0 ${stockUnit}）` : `剩 ${data.quantity} ${stockUnit}`;
      putPrice($("detail-price"), data, true);
      const canAdd = data.quantity >= (data.minimum ?? 1) && (data.originalPrice || data.discountPrice);
      if (data.shortStock) $("detail-quantity").textContent += "，不足起购量";
      const action = button("gold-button", canAdd ? "加入购物车" : "想要这个商品？告诉我们");
      action.onclick = async () => {
        if (!canAdd) { detail.close(); ask([data.name, data.spec].join(" ")); return; }
        action.disabled = true;
        if (await cart.add(data.id) && selectedId === data.id) detail.close();
        else action.disabled = false;
      };
      $("detail-actions").replaceChildren(action);
      photos = Array.isArray(data.gallery) ? [...new Set(data.gallery.map(localImage).filter(Boolean))] : [];
      detailMessage.hidden = true;
      detailBody.hidden = false;
      detail.dataset.state = "ready";
      if (photos.length) {
        gallery.hidden = false;
        galleryControls.hidden = photos.length < 2;
        showPhoto(0);
      }
    } catch {
      if (!detail.open || signal.aborted) return;
      detail.dataset.state = "error";
      detailMessage.textContent = "商品详情加载失败，请重试。";
      detailRetry.hidden = false;
    }
  }

  function openDetail(product, target) {
    const id = idOf(product.id);
    if (!id || detail.open) return;
    opener = target;
    knownVariants.clear();
    detailVariants.replaceChildren();
    variantsField.hidden = true;
    detailTitle.textContent = scalar(product.name) || "商品详情";
    detail.showModal();
    detail.scrollTop = 0;
    void loadDetail(id);
  }

  detailRetry.addEventListener("click", () => {
    detail.querySelector(".sheet-close").focus({ preventScroll: true });
    void loadDetail(selectedId);
  });
  detail.addEventListener("close", () => {
    detailController?.abort();
    resetPhoto();
    gesture = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  });
  detail.addEventListener("click", event => { if (event.target === detail) detail.close(); });
  prev.addEventListener("click", () => showPhoto(photoIndex - 1));
  next.addEventListener("click", () => showPhoto(photoIndex + 1));
  galleryFrame.addEventListener("pointerdown", event => {
    if (event.pointerType === "touch" && event.isPrimary) {
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
  });
  galleryFrame.addEventListener("pointercancel", () => { gesture = null; });
  galleryFrame.addEventListener("pointerup", event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    gesture = null;
    if (Math.abs(dx) > 36 && Math.abs(dx) > 1.3 * Math.abs(dy)) showPhoto(photoIndex + (dx < 0 ? 1 : -1));
  });

  if (search) initBrowse();
  else void popular();
})();
