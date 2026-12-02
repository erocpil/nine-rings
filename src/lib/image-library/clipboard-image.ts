import { DEFAULT_IMAGE_RECIPE, type ImageTransformRecipe } from "./view-transform";

function encodeImage(image: HTMLImageElement, recipe: ImageTransformRecipe): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const { naturalWidth: width, naturalHeight: height } = image;
  const sideways = recipe.quarterTurns % 2 !== 0;
  canvas.width = sideways ? height : width;
  canvas.height = sideways ? width : height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法转换图片");
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((recipe.quarterTurns * Math.PI) / 2);
  context.scale(recipe.flipHorizontal ? -1 : 1, recipe.flipVertical ? -1 : 1);
  context.drawImage(image, -width / 2, -height / 2);
  return new Promise((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error("无法转换图片")), "image/png",
  ));
}

async function imageForClipboard(image: HTMLImageElement, recipe: ImageTransformRecipe) {
  try {
    return await encodeImage(image, recipe);
  } catch (error) {
    const source = image.currentSrc || image.src;
    if (!(error instanceof DOMException) || error.name !== "SecurityError" || !/^https?:/i.test(source)) throw error;
    // An image can display without CORS approval. Request a readable copy
    // directly from its server when the server permits anonymous CORS.
    const readable = new Image();
    readable.crossOrigin = "anonymous";
    readable.src = source;
    try {
      await readable.decode();
      return await encodeImage(readable, recipe);
    } catch {
      throw new Error("无法复制图片，图源未允许跨域读取");
    }
  }
}

export async function copyImageToClipboard(image: HTMLImageElement | null, recipe = DEFAULT_IMAGE_RECIPE) {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("当前环境不支持复制图片");
  if (!image?.complete || !image.naturalWidth) throw new Error("图片尚未加载完成");
  // WebKit requires the write to start during the original button gesture.
  const png = Promise.resolve().then(() => imageForClipboard(image, recipe));
  void png.catch(() => {});
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  } catch {
    await png;
    throw new Error("无法写入剪贴板");
  }
}
