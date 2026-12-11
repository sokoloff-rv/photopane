import { t } from '../i18n';
import { el } from '../core/util';
import { openDialog } from './dialog';
import { LOCAL_MODELS, ModelId, allowDownload, isModelDownloaded, modelSizeMb, wasDroppedForRoom } from '../ai/models';

/**
 * Before anything that needs a local model which is not downloaded yet: which model it is and how large, asked
 * once. A model is never downloaded without this answer (or the download button in the AI settings). True to go
 * on; false when declined, or, without asking, when `wanted` says the work is no longer wanted by the time the
 * cache has been looked in.
 */
export async function confirmModelDownload(id: ModelId, wanted: () => boolean = () => true): Promise<boolean> {
  const cached = await isModelDownloaded(id);
  if (!wanted()) return false;
  if (cached) return true;
  const ok = await new Promise<boolean>(res => openDialog({
    title: t('ai.modelDownloadTitle'),
    // (a model the browser would not keep, let go from memory since: said as it is, not as a first download)
    body: el('p', { class: 'dlg-text' }, t(wasDroppedForRoom(id) ? 'ai.modelDownloadAgain' : 'ai.modelDownloadText', LOCAL_MODELS[id].title, modelSizeMb(id))),
    width: 400, okLabel: t('ai.modelDownloadOk'),
    onOk: () => res(true), onCancel: () => res(false),
  }));
  if (ok) allowDownload(id);
  return ok;
}

/**
 * The same for several models needed at once (batch processing that upscales and removes the background): those
 * not downloaded yet, asked about in one question.
 */
export async function confirmModelDownloads(ids: ModelId[]): Promise<boolean> {
  const missing: ModelId[] = [];
  for (const id of ids) if (!(await isModelDownloaded(id))) missing.push(id);
  if (missing.length < 2) return missing.length ? confirmModelDownload(missing[0]) : true;
  // (a name is not broken at its hyphen: IS-Net)
  const list = missing.map(id => `${LOCAL_MODELS[id].title.replace(/-/g, '\u2011')} (${modelSizeMb(id)} ${t('ai.mb')})`).join(', ');
  const ok = await new Promise<boolean>(res => openDialog({
    title: t('ai.modelDownloadTitle'),
    body: el('p', { class: 'dlg-text' }, t('ai.modelsDownloadText', list)),
    width: 400, okLabel: t('ai.modelDownloadOk'),
    onOk: () => res(true), onCancel: () => res(false),
  }));
  if (ok) missing.forEach(allowDownload);
  return ok;
}
