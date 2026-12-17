const drawings = [
  '<path d="M5 18V6Q5 3 8 5L14 10Q20 8 26 10L32 5Q35 3 35 6V18Q39 35 20 35Q1 35 5 18Z"/><path d="M13 19v2m14-2v2M15 26q2 4 5 0q3 4 5 0"/>',
  '<path d="M4 14L10 6H30L36 14V31Q36 34 33 34H7Q4 34 4 31ZM4 14H36M20 6v8"/><path d="M15 27Q20 17 25 27Q26 30 20 29Q14 30 15 27ZM13 23v-1m14 1v-1m-9-2v-1m4 1v-1"/>',
  '<path d="M3 11l10-5 14 5 10-5v24l-10 5-14-5-10 5ZM13 6v24m14-19v24"/><path d="M20 26c-2-3-7-7-7-12a7 7 0 0 1 14 0c0 5-5 9-7 12Z"/><circle cx="20" cy="14" r="2"/>',
  '<path d="M2 6h4l5 20q0 2 3 2h16q3 0 4-4l3-11H9"/><path d="M13 13Q12 6 16 6L20 9H25L29 6Q33 6 32 13M18 18q4 6 9 0"/><circle cx="15" cy="34" r="2"/><circle cx="30" cy="34" r="2"/>',
  '<path d="M20 35Q2 24 3 14C4 3 15 3 20 10C25 3 36 3 37 14Q38 24 20 35Z"/><path d="M15 23Q20 13 25 23Q26 26 20 25Q14 26 15 23ZM13 18v-1m14 1v-1m-9-2v-1m4 1v-1"/>'
];
function icon(i, selected) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" stroke="' +
    (selected ? '#38200c' : '#806e58') + '" fill="' + (selected ? '#ffcc27' : '#fffdf7') +
    '" stroke-linejoin="round" stroke-linecap="round" stroke-width="2.6">' + drawings[i] + '</svg>';
  return "background-image:url(data:image/svg+xml," + encodeURIComponent(svg) + ")";
}
Component({
  lifetimes: {
    attached() {
      const app = getApp();
      app.docks.add(this);
      app.badge();
    },
    detached() { getApp().docks.delete(this); }
  },
  data: {
    selected: "pages/home", sheetOpen: false, badge: "",
    tabs: ["home", "catalog", "guide", "cart", "wish"].map((name, i) => ({
      route: "pages/" + name, title: ["首页","全部商品","店内找货","购物车","心愿单"][i],
      active: icon(i,true), normal: icon(i,false)
    }))
  },
  methods: {
    go(e) {
      const route = e.currentTarget.dataset.route;
      if (route !== this.data.selected) wx.switchTab({ url: "/" + route });
    }
  }
});
