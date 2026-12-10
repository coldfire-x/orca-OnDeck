'use strict';

var IMAGE_FILE_EXTENSIONS = {
  png: true,
  jpg: true,
  jpeg: true,
  gif: true,
  webp: true,
  heic: true
};

function isNil(obj) {
  return !obj || (typeof obj.isNil === 'function' && obj.isNil());
}

function getPngFileType() {
  if (typeof $.NSBitmapImageFileTypePNG === 'number') {
    return $.NSBitmapImageFileTypePNG;
  }
  if (typeof $.NSPNGFileType === 'number') {
    return $.NSPNGFileType;
  }
  return 4;
}

function convertAndWritePng(img, rawData, outPath) {
  var bitmapRep = null;
  if (!isNil(rawData)) {
    bitmapRep = $.NSBitmapImageRep.imageRepWithData(rawData);
  }
  if (isNil(bitmapRep) && !isNil(img)) {
    var tiffData = img.TIFFRepresentation;
    if (!isNil(tiffData) && Number(tiffData.length) > 0) {
      bitmapRep = $.NSBitmapImageRep.imageRepWithData(tiffData);
    }
  }
  if (isNil(bitmapRep)) {
    return null;
  }

  var pngData = bitmapRep.representationUsingTypeProperties(getPngFileType(), $({}));
  if (isNil(pngData)) {
    return null;
  }
  var bytes = Number(pngData.length);
  if (!(bytes > 0)) {
    return null;
  }

  var w = Math.round(Number(bitmapRep.pixelsWide));
  var h = Math.round(Number(bitmapRep.pixelsHigh));
  if ((!(w > 0) || !(h > 0)) && !isNil(img)) {
    var sz = img.size;
    if (!(w > 0) && sz && Number(sz.width) > 0) {
      w = Math.round(Number(sz.width));
    }
    if (!(h > 0) && sz && Number(sz.height) > 0) {
      h = Math.round(Number(sz.height));
    }
  }
  if (!(w > 0)) w = 1;
  if (!(h > 0)) h = 1;

  var wrote = pngData.writeToFileAtomically(outPath, true);
  if (!wrote) {
    throw new Error('write_failed');
  }

  return JSON.stringify({ kind: 'image', w: w, h: h, bytes: bytes });
}

function run(argv) {
  if (!argv || argv.length !== 1 || typeof argv[0] !== 'string' || argv[0].length === 0) {
    throw new Error('invalid_args');
  }

  ObjC.import('AppKit');
  ObjC.import('Foundation');

  var outPath = argv[0];
  var pb = $.NSPasteboard.generalPasteboard;
  if (isNil(pb)) {
    return JSON.stringify({ kind: 'none' });
  }

  // 1. Finder-copied file URL: image extensions -> convert to PNG; other extensions -> none (fall through to pbpaste filename).
  var fileUrlNs = pb.stringForType('public.file-url');
  if (!isNil(fileUrlNs)) {
    var urlStr = ObjC.unwrap(fileUrlNs);
    if (typeof urlStr === 'string' && urlStr.length > 0) {
      var url = $.NSURL.URLWithString(urlStr);
      if (!isNil(url) && url.isFileURL) {
        var resolvedUrl = !isNil(url.filePathURL) ? url.filePathURL : url;
        var pathNs = resolvedUrl.path;
        var filePath = !isNil(pathNs) ? ObjC.unwrap(pathNs) : '';
        if (typeof filePath === 'string' && filePath.length > 0) {
          var slashIdx = filePath.lastIndexOf('/');
          var dotIdx = filePath.lastIndexOf('.');
          var ext = dotIdx > slashIdx ? filePath.slice(dotIdx + 1).toLowerCase() : '';
          if (IMAGE_FILE_EXTENSIONS[ext] === true) {
            var fileImg = $.NSImage.alloc.initWithContentsOfFile(filePath);
            if (!isNil(fileImg)) {
              var fromFile = convertAndWritePng(fileImg, null, outPath);
              if (fromFile) {
                return fromFile;
              }
            }
          }
        }
      }
      return JSON.stringify({ kind: 'none' });
    }
  }

  // 2. Text priority: if non-empty UTF-8 plain text exists, fall through to pbpaste.
  var textNs = pb.stringForType('public.utf8-plain-text');
  if (!isNil(textNs)) {
    var textStr = ObjC.unwrap(textNs);
    if (typeof textStr === 'string' && textStr.length > 0) {
      return JSON.stringify({ kind: 'none' });
    }
  }

  // 3. Direct image data on pasteboard (PNG preferred, then TIFF).
  var pngTypeStr = $.NSPasteboardTypePNG || 'public.png';
  var tiffTypeStr = $.NSPasteboardTypeTIFF || 'public.tiff';
  var rawData = pb.dataForType(pngTypeStr);
  if (isNil(rawData) || Number(rawData.length) === 0) {
    rawData = pb.dataForType('public.png');
  }
  if (isNil(rawData) || Number(rawData.length) === 0) {
    rawData = pb.dataForType(tiffTypeStr);
  }
  if (isNil(rawData) || Number(rawData.length) === 0) {
    rawData = pb.dataForType('public.tiff');
  }

  if (!isNil(rawData) && Number(rawData.length) > 0) {
    var pasteImg = $.NSImage.alloc.initWithData(rawData);
    var fromPaste = convertAndWritePng(pasteImg, rawData, outPath);
    if (fromPaste) {
      return fromPaste;
    }
  }

  // 4. Nothing image-like on pasteboard.
  return JSON.stringify({ kind: 'none' });
}
