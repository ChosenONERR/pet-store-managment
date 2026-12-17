const contact = require("../contact");
Page({
  ...contact.methods,
  data: { addressText:contact.store.address, hasContact:contact.available },
  onShow() { getApp().syncPage(this,"pages/guide"); }
});
