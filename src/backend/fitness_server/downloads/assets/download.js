const downloadStatus = document.querySelector("#download-status");
const backup = document.querySelector(".download-actions .download-backup");
const copyButton = document.querySelector(".download-copy");
const copyStatus = document.querySelector(".download-copy-status");
const manualAddress = document.querySelector(".download-address");
const addressField = manualAddress.querySelector("input");
let reminder;

for (const link of document.querySelectorAll(".download-actions a")) {
  link.addEventListener("click", () => {
    clearTimeout(reminder);
    downloadStatus.textContent = "正在请求下载。请留意浏览器提示或查看下载列表。";
    reminder = setTimeout(() => {
      downloadStatus.textContent = backup && link !== backup
        ? "若下载列表没有安装包，可点「备用下载（原站）」重试。"
        : "请查看浏览器的下载列表。若未下载，可复制原站链接到地址栏打开。";
    }, 4000);
  });
}

copyButton.hidden = false;
copyButton.addEventListener("click", async () => {
  const url = new URL(copyButton.dataset.copyUrl, location.href).href;
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    manualAddress.hidden = false;
    addressField.value = url;
    addressField.focus();
    addressField.select();
    copyStatus.textContent = "请长按下面的地址复制。";
    return;
  }
  manualAddress.hidden = true;
  copyStatus.textContent = "原站链接已复制。";
});
