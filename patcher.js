const crcTable = Uint32Array.from({length: 256}, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

// BPS1 uses biased variable-length integers and relative offsets for copy actions.
function applyBps(source, patch) {
  const end = patch.length - 12;
  if (end < 7 || String.fromCharCode(...patch.subarray(0, 4)) !== 'BPS1')
    throw Error('Invalid BPS header.');
  const footer = new DataView(patch.buffer, patch.byteOffset + end, 12);
  if (crc32(patch.subarray(0, -4)) !== footer.getUint32(8, true))
    throw Error('Patch checksum mismatch. Download the patch again.');
  if (crc32(source) !== footer.getUint32(0, true)) throw Error('Source checksum mismatch.');
  let pos = 4;
  function number() {
    let value = 0,
      scale = 1;
    while (pos < end && Number.isSafeInteger(scale)) {
      const byte = patch[pos++];
      value += (byte & 127) * scale;
      if (!Number.isSafeInteger(value)) break;
      if (byte & 128) return value;
      scale *= 128;
      value += scale;
    }
    throw Error('Invalid patch number.');
  }
  if (number() !== source.length) throw Error('Source size mismatch.');
  const size = number();
  if (size !== 67108864) throw Error('Unexpected output size.');
  const metadata = number();
  pos += metadata;
  const target = new Uint8Array(size);
  let written = 0,
    sourceOffset = 0,
    targetOffset = 0;
  while (pos < end && written < size) {
    const action = number(),
      mode = action % 4,
      length = Math.floor(action / 4) + 1;
    if (length > size - written) throw Error('Invalid patch length.');
    if (mode === 0) target.set(source.subarray(written, written + length), written);
    else if (mode === 1) {
      if (length > end - pos) throw Error('Incomplete patch data.');
      target.set(patch.subarray(pos, pos + length), written);
      pos += length;
    } else {
      const relative = number(),
        delta = Math.floor(relative / 2) * (relative % 2 ? -1 : 1);
      if (mode === 2) {
        sourceOffset += delta;
        if (sourceOffset < 0 || sourceOffset + length > source.length)
          throw Error('Source copy out of bounds.');
        target.set(source.subarray(sourceOffset, sourceOffset + length), written);
        sourceOffset += length;
      } else {
        targetOffset += delta;
        if (targetOffset < 0 || targetOffset >= written) throw Error('Target copy out of bounds.');
        for (let j = 0; j < length; j++) target[written + j] = target[targetOffset++];
      }
    }
    written += length;
  }
  if (pos !== end || written !== size) throw Error('Incomplete patch.');
  if (crc32(target) !== footer.getUint32(4, true)) throw Error('Output checksum mismatch.');
  return target;
}

// Encode differences against the player's original file so an external
// patcher can produce the verified English output in one pass.
function directPatch(source, target) {
  const parts = [new TextEncoder().encode('BPS1')];
  function number(value) {
    const bytes = [];
    while (value >= 128) {
      bytes.push(value & 127);
      value = Math.floor(value / 128) - 1;
    }
    bytes.push(value | 128);
    parts.push(Uint8Array.from(bytes));
  }
  number(source.length);
  number(target.length);
  number(0);
  let start = 0;
  while (start < target.length) {
    const changed = source[start] !== target[start];
    let end = start + 1;
    if (changed) {
      // Include short identical gaps in literals to avoid tiny copy commands.
      let lastChange = start;
      while (end < target.length && end - lastChange <= 8) {
        if (source[end] !== target[end]) lastChange = end;
        end++;
      }
      end = lastChange + 1;
    } else {
      while (end < target.length && source[end] === target[end]) end++;
    }
    number((end - start - 1) * 4 + (changed ? 1 : 0));
    if (changed) parts.push(target.subarray(start, end));
    start = end;
  }
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const patch = new Uint8Array(length + 12);
  let offset = 0;
  for (const part of parts) {
    patch.set(part, offset);
    offset += part.length;
  }
  const footer = new DataView(patch.buffer, length);
  footer.setUint32(0, crc32(source), true);
  footer.setUint32(4, crc32(target), true);
  footer.setUint32(8, crc32(patch.subarray(0, -4)), true);
  return patch;
}

const sourceHash = '63305cc741b7177299b3777f80dc553600bf9c1b96a5701daa32744ea90a46db';
const sczHash = 'bbd8a14f3383b676689b6dfd2d8ca58fc2ae3f6b23cb44f5758f6a726c2c520d';

async function fetchPatch(url = document.querySelector('#bps').href) {
  const response = await fetch(url, {cache: 'no-cache'});
  if (!response.ok) throw Error('Could not load the patch. Retry the download.');
  return new Uint8Array(await response.arrayBuffer());
}
document.querySelector('#verification').addEventListener('toggle', async (event) => {
  if (!event.currentTarget.open) return;
  const label = document.querySelector('#patch-hash');
  try { label.textContent = await hash(await fetchPatch()); }
  catch (error) { label.textContent = error.message; }
});
async function hash(data) {
  if (!globalThis.crypto?.subtle)
    throw Error(
      'Open the site over HTTPS, localhost, or use the standalone HTML in a current browser.',
    );
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
const picker = document.querySelector('#rom'),
  statusLine = document.querySelector('#status');
const result = document.querySelector('#save'),
  button = document.querySelector('#apply');
const matched = document.querySelector('#matched-bps');
let outputUrl, patchUrl;
function clearResult() {
  if (patchUrl) URL.revokeObjectURL(patchUrl);
  patchUrl = null;
  matched.hidden = true;
  matched.removeAttribute('href');
  if (outputUrl) URL.revokeObjectURL(outputUrl);
  result.hidden = true;
  result.removeAttribute('href');
  outputUrl = null;
}
picker.onchange = () => {
  clearResult();
  button.disabled = !picker.files.length;
  statusLine.textContent = picker.files.length
    ? 'Ready to check your file.'
    : 'Choose your Japanese .nds file to begin.';
};
document.querySelector('#patch-form').onsubmit = async (event) => {
  event.preventDefault();
  const file = picker.files[0];
  if (!file || button.disabled) return;
  clearResult();
  picker.disabled = button.disabled = true;
  try {
    if (file.size !== 67108864)
      throw Error('Use the extracted, untrimmed 64 MiB Japanese .nds file.');
    statusLine.textContent = 'Checking the cartridge dump…';
    const original = new Uint8Array(await file.arrayBuffer());
    let source = original;
    const digest = await hash(source);
    if (digest === sczHash) {
      source = applyBps(source, await fetchPatch('assets/scz-compat.bps'));
      if (await hash(source) !== sourceHash)
        throw Error('The 0249 compatibility patch failed verification.');
    } else if (digest !== sourceHash)
      throw Error(
        'Unknown ROM checksum. Check your Japanese .nds against the two hashes under File verification.',
      );
    statusLine.textContent = 'Applying the English patch…';
    const english = await fetchPatch();
    const target = applyBps(source, english);
    const patch = digest === sczHash ? directPatch(original, target) : english;
    const variant = digest === sczHash ? '0249 SCZ' : 'standard';
    patchUrl = URL.createObjectURL(new Blob([patch], { type: 'application/octet-stream' }));
    matched.href = patchUrl;
    matched.download = 'Endless_Summer_English_' + variant.replace(' ', '_') + '.bps';
    matched.textContent = 'Save BPS for ' + variant + ' ROM';
    matched.hidden = false;
    outputUrl = URL.createObjectURL(new Blob([target], { type: 'application/octet-stream' }));
    result.href = outputUrl;
    result.hidden = false;
    statusLine.textContent = 'Verified. Your English ROM is ready to save.';
    result.focus();
  } catch (error) {
    statusLine.textContent = error.message;
  } finally {
    picker.disabled = false;
    button.disabled = !picker.files.length;
  }
};
