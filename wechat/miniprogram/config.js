const simulatorOrigin = "http://127.0.0.1:8000";

// Set the approved HTTPS origin for each version you want to use on phones.
const apiOrigins = {
  develop: "",
  trial: "",
  release: "",
};

function getApiOrigin() {
  const { envVersion } = wx.getAccountInfoSync().miniProgram;
  const { platform } = wx.getDeviceInfo();
  if (platform === "devtools" && envVersion === "develop") return simulatorOrigin;

  const origin = apiOrigins[envVersion];
  if (!origin || !/^https:\/\/[a-z0-9.-]+\.[a-z][a-z0-9-]*(?::\d{1,5})?$/i.test(origin)) {
    throw new Error("此版本尚未配置 HTTPS 点餐服务，请联系店家。");
  }
  return origin;
}

module.exports = { getApiOrigin };
