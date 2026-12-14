// Included only in an isolated team build. Never persist codes or sessions.
const origin = "https://api.xingbanpet.top";
let current = null;
function enabled() {
  return ["develop", "trial"].includes(wx.getAccountInfoSync().miniProgram.envVersion);
}

function session() {
  if (!current) {
    const pending = new Promise((resolve, reject) => {
      wx.login({
        timeout: 8000, fail: reject,
        success({ code }) {
          if (!code) return reject({ statusCode: 401 });
          wx.request({
            url: origin + "/trial/session", method: "POST", data: { code }, timeout: 8000,
            header: { "content-type": "application/json" }, fail: reject,
            success({ statusCode, data }) {
              if (statusCode === 200 && /^[0-9a-f]{64}$/.test(data?.token)) resolve(data.token);
              else reject({ statusCode: statusCode === 200 ? 503 : statusCode });
            }
          });
        }
      });
    });
    current = pending;
    pending.catch(() => { if (current === pending) current = null; });
  }
  return current;
}

async function read(method, options) {
  if (!enabled() || !options.url.startsWith(origin + "/")) return options.fail({ statusCode: 403 });
  for (let attempt = 0; attempt < 2; attempt++) {
    const pending = session();
    const token = await pending;
    const result = await new Promise((resolve, reject) => {
      wx[method]({ ...options, header: { Authorization: "Bearer " + token }, success: resolve, fail: reject });
    });
    if (![401, 403].includes(result.statusCode)) return options.success(result);
    if (current === pending) current = null;
    if (result.statusCode === 403 || attempt) return options.fail({ statusCode: result.statusCode });
  }
}

module.exports = { origin, enabled,
  request: options => read("request", options).catch(options.fail),
  downloadFile: options => read("downloadFile", options).catch(options.fail)
};
