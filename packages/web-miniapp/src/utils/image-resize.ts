export async function resizeReceiptImage(
  file: File,
  maxDimension = 1600,
  jpegQuality = 0.78,
): Promise<File> {
  if (!file.type.startsWith('image/')) {
    return file;
  }

  let bitmap: ImageBitmap | null = null;
  let objectUrl: string | null = null;
  try {
    let srcWidth = 0;
    let srcHeight = 0;
    let drawSource: CanvasImageSource;

    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file);
      srcWidth = bitmap.width;
      srcHeight = bitmap.height;
      drawSource = bitmap;
    } else {
      objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = objectUrl!;
      });
      srcWidth = img.naturalWidth;
      srcHeight = img.naturalHeight;
      drawSource = img;
    }

    if (srcWidth <= 0 || srcHeight <= 0) {
      return file;
    }

    const largestSide = Math.max(srcWidth, srcHeight);
    if (largestSide <= maxDimension && file.type === 'image/jpeg' && file.size <= 250_000) {
      return file;
    }

    const scale = largestSide > maxDimension ? maxDimension / largestSide : 1;
    const dstWidth = Math.max(1, Math.round(srcWidth * scale));
    const dstHeight = Math.max(1, Math.round(srcHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dstWidth;
    canvas.height = dstHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return file;
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dstWidth, dstHeight);
    ctx.drawImage(drawSource, 0, 0, dstWidth, dstHeight);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', jpegQuality),
    );
    if (!blob || blob.size === 0) {
      return file;
    }

    if (blob.size >= file.size && largestSide <= maxDimension) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'receipt';
    return new File([blob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: file.lastModified,
    });
  } catch {
    return file;
  } finally {
    bitmap?.close();
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
