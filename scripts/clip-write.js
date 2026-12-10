'use strict';

var TEST_PASTEBOARD_REGEX = /^com\.ondeck\.test\.[A-Za-z0-9._-]{1,64}$/;

var ALLOWED_ERRORS = {
  invalid_args: true,
  invalid_image: true,
  tiff_failed: true,
  bitmap_failed: true,
  png_failed: true,
  pasteboard_item_failed: true,
  pasteboard_data_failed: true,
  pasteboard_unavailable: true,
  pasteboard_write_failed: true,
  jxa_type_error: true,
  jxa_error: true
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

function resolvePasteboard() {
  var procInfo = $.NSProcessInfo.processInfo;
  if (!isNil(procInfo)) {
    var env = procInfo.environment;
    if (!isNil(env)) {
      var rawName = env.objectForKey('ON_DECK_TEST_PASTEBOARD');
      if (!isNil(rawName)) {
        var name = ObjC.unwrap(rawName);
        if (typeof name === 'string' && TEST_PASTEBOARD_REGEX.test(name)) {
          return $.NSPasteboard.pasteboardWithName(name);
        }
      }
    }
  }
  return $.NSPasteboard.generalPasteboard;
}

function run(argv) {
  try {
    if (!argv || argv.length !== 1 || typeof argv[0] !== 'string' || argv[0].length === 0) {
      throw new Error('invalid_args');
    }

    ObjC.import('AppKit');
    ObjC.import('Foundation');

    var imgPath = argv[0];
    var img = $.NSImage.alloc.initWithContentsOfFile(imgPath);
    if (isNil(img)) {
      throw new Error('invalid_image');
    }

    var tiffData = img.TIFFRepresentation;
    if (isNil(tiffData) || Number(tiffData.length) <= 0) {
      throw new Error('tiff_failed');
    }

    var bitmapRep = $.NSBitmapImageRep.imageRepWithData(tiffData);
    if (isNil(bitmapRep)) {
      throw new Error('bitmap_failed');
    }

    var pngData = bitmapRep.representationUsingTypeProperties(getPngFileType(), $({}));
    if (isNil(pngData) || Number(pngData.length) <= 0) {
      throw new Error('png_failed');
    }

    var pngTypeStr = $.NSPasteboardTypePNG || 'public.png';
    var tiffTypeStr = $.NSPasteboardTypeTIFF || 'public.tiff';

    var item = $.NSPasteboardItem.alloc.init;
    if (isNil(item)) {
      throw new Error('pasteboard_item_failed');
    }
    if (!item.setDataForType(pngData, pngTypeStr) || !item.setDataForType(tiffData, tiffTypeStr)) {
      throw new Error('pasteboard_data_failed');
    }

    var pb = resolvePasteboard();
    if (isNil(pb)) {
      throw new Error('pasteboard_unavailable');
    }

    pb.clearContents;
    var wrote = pb.writeObjects($.NSArray.arrayWithObject(item));
    if (!wrote) {
      throw new Error('pasteboard_write_failed');
    }

    return JSON.stringify({ ok: true });
  } catch (err) {
    var msg = err && typeof err.message === 'string' ? err.message : '';
    if (Object.prototype.hasOwnProperty.call(ALLOWED_ERRORS, msg)) {
      throw new Error(msg);
    }
    if (err && err.name === 'TypeError') {
      throw new Error('jxa_type_error');
    }
    throw new Error('jxa_error');
  }
}
