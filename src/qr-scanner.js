import jsQR from "jsqr";

export function openScanner(findPart) {
  if (document.querySelector("#scanner")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "scanner";
  dialog.innerHTML = `<div class="dialog-head"><h2>Найти по QR</h2>
    <button type="button" id="scanner-close" aria-label="Закрыть">✕</button></div>
    <div class="dialog-body">
      <video id="scanner-video" playsinline muted hidden aria-label="Изображение с камеры"></video>
      <button id="camera-start">Включить камеру</button>
      <label class="scanner-file">Или выберите фото QR-кода<input type="file" accept="image/*"></label>
      <p role="status"></p>
    </div>`;
  const video = dialog.querySelector("video");
  const status = dialog.querySelector("[role=status]");
  const camera = dialog.querySelector("#camera-start");
  const input = dialog.querySelector("input");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  let stream;
  let timer;
  let previousCode;
  let requestAge = 0;

  function decode(source, width, height) {
    const scale = Math.min(1, 1280 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(pixels.data, pixels.width, pixels.height)
      ?.data?.trim()
      .toUpperCase();
  }
  function apply(code) {
    if (!code || previousCode === code) return;
    previousCode = code;
    const openPart = findPart(code);
    if (openPart) {
      dialog.close();
      openPart();
      return;
    }
    status.textContent =
      "Деталь с этим QR-кодом не найдена. Проверьте этикетку или обновите склад.";
  }
  function scanFrame() {
    if (!dialog.open || !stream) return;
    if (video.readyState >= 2)
      apply(decode(video, video.videoWidth, video.videoHeight));
    if (dialog.open && stream) timer = setTimeout(scanFrame, 160);
  }
  function stopCamera() {
    requestAge += 1;
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    video.srcObject = null;
    video.hidden = true;
    camera.disabled = false;
  }
  camera.onclick = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      status.textContent = "Камера недоступна. Выберите фотографию QR-кода.";
      return;
    }
    const currentRequest = ++requestAge;
    camera.disabled = true;
    status.textContent = "Ожидаю доступ к камере…";
    try {
      const next = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (!dialog.open || currentRequest !== requestAge) {
        next.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = next;
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      if (!dialog.open || currentRequest !== requestAge) return;
      status.textContent = "Наведите камеру на QR-код этикетки.";
      scanFrame();
    } catch {
      if (currentRequest !== requestAge) return;
      stopCamera();
      status.textContent =
        "Не удалось открыть камеру. Разрешите доступ или выберите фото.";
    }
  };
  input.onchange = async () => {
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    stopCamera();
    const currentRequest = requestAge;
    previousCode = undefined;
    try {
      const image = await createImageBitmap(file);
      let code;
      try {
        code = decode(image, image.width, image.height);
      } finally {
        image.close();
      }
      if (!dialog.open || currentRequest !== requestAge) return;
      if (code) apply(code);
      else
        status.textContent =
          "QR-код не распознан. Выберите чёткое фото этикетки.";
    } catch {
      if (currentRequest === requestAge && dialog.open)
        status.textContent = "Не удалось открыть фотографию.";
    }
  };
  dialog.querySelector("#scanner-close").onclick = () => dialog.close();
  dialog.addEventListener(
    "close",
    () => {
      window.removeEventListener("pagehide", stopCamera);
      stopCamera();
      dialog.remove();
    },
    { once: true },
  );
  window.addEventListener("pagehide", stopCamera, { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
