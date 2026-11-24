import { tr, useLanguage } from './i18n-runtime';

export { useLanguage as useLang } from './i18n-runtime';


const dict: Record<string, { en: string }> = {
  'swarm.taskDetail.heading': { en: 'Task details' },
  'swarm.taskDetail.content': { en: 'Full task details' },
  'swarm.taskDetail.owner': { en: 'Owner' },
  'swarm.taskDetail.unassigned': { en: 'Unassigned' },
  'swarm.taskDetail.status': { en: 'Status' },
  'swarm.taskDetail.status.open': { en: 'Open' },
  'swarm.taskDetail.status.assigned': { en: 'Assigned' },
  'swarm.taskDetail.status.planning': { en: 'Planning' },
  'swarm.taskDetail.status.building': { en: 'Building' },
  'swarm.taskDetail.status.review': { en: 'In review' },
  'swarm.taskDetail.status.done': { en: 'Done' },
  'swarm.taskDetail.status.blocked': { en: 'Blocked' },
  'swarm.taskDetail.status.cancelled': { en: 'Cancelled' },
  'swarm.taskDetail.description': { en: 'Description' },
  'swarm.taskDetail.noDescription': { en: 'No description was recorded.' },
  'swarm.taskDetail.blockingReason': { en: 'Blocking reason' },
  'swarm.taskDetail.noBlockingReason': { en: 'No blocking reason was recorded.' },
  'swarm.taskDetail.acceptance': { en: 'Acceptance criteria' },
  'swarm.taskDetail.noAcceptance': { en: 'No acceptance criteria were recorded.' },
  'swarm.taskDetail.dependencies': { en: 'Dependencies' },
  'swarm.taskDetail.noDependencies': { en: 'No dependencies were recorded.' },
  'swarm.taskDetail.files': { en: 'Files' },
  'swarm.taskDetail.notes': { en: 'Notes' },
  'swarm.taskDetail.noNotes': { en: 'No notes were recorded.' },
  'swarm.add.title': { en: 'Add agent' },
  'swarm.add.reportsTo': { en: 'Reports to' },
  'swarm.add.reportsToAgent': { en: 'Reports to agent' },
  'swarm.add.limit': { en: 'The limit of {count} agents in Performance settings has been reached.' },
  'swarm.add.failed': { en: 'The agent could not be added. Check the notification and try again.' },
  'swarm.add.starting': { en: 'Starting…' },
  'swarm.add.submit': { en: 'Add and start' },
  'common.cancel': { en: 'Cancel' },
  'common.confirm': { en: 'Confirm' },
  'common.close': { en: 'Close' },
  'common.delete': { en: 'Delete' },
  'common.rename': { en: 'Rename' },
  'common.refresh': { en: 'Refresh' },
  'common.search': { en: 'Search' },
  'common.open': { en: 'Open' },
  'common.back': { en: 'Back' },
  'common.forward': { en: 'Forward' },
  'common.up': { en: 'Up' },
  'common.retry': { en: 'Retry' },
  'common.ok': { en: 'OK' },
  'common.size': { en: 'Size' },
  'common.name': { en: 'Name' },
  'common.modified': { en: 'Modified' },
  'common.type': { en: 'Type' },
  'common.path': { en: 'Path' },
  'common.loading': { en: 'Loading...' },
  'common.empty': { en: 'This folder is empty' },
  'common.copy_path': { en: 'Copy path' },
  'common.copied': { en: 'Copied!' },
  'common.upload': { en: 'Upload' },
  'common.download': { en: 'Download' },
  'common.new_folder': { en: 'New folder' },
  'common.properties': { en: 'Properties' },
  'common.selected': { en: 'selected' },
  'common.items': { en: 'items' },
  'common.unknown': { en: 'Unknown' },
  'common.bytes': { en: 'B' },
  'common.kb': { en: 'KB' },
  'common.mb': { en: 'MB' },
  'common.gb': { en: 'GB' },
  'android.files': { en: 'Files' },
  'android.files.title': { en: 'Android Device Explorer' },
  'android.files.select_device': { en: 'Select an Android device' },
  'android.files.no_devices': { en: 'No Android devices connected' },
  'android.files.no_devices_hint': {
    en: 'Plug your phone in via USB or pair it over Wi-Fi to start browsing.',
  },
  'android.files.browse_files': { en: 'Browse files' },
  'android.files.unauthorized_title': { en: 'Unauthorized device' },
  'android.files.unauthorized_hint': {
    en: 'Unlock the phone and tap "Allow" on the USB debugging prompt.',
  },
  'android.files.offline_title': { en: 'Device offline' },
  'android.files.offline_hint': {
    en: 'The device is not reachable. Reconnect and try again.',
  },
  'android.files.permission_denied': { en: 'Permission denied' },
  'android.files.permission_denied_hint': {
    en: 'Android blocks this folder. Try /sdcard or grant the necessary permission.',
  },
  'android.files.not_found': { en: 'Folder not found' },
  'android.files.storage': { en: 'Storage' },
  'android.files.free': { en: 'free of' },
  'android.files.favorites': { en: 'Favorites' },
  'android.files.fav.internal': { en: 'Internal storage' },
  'android.files.fav.download': { en: 'Download' },
  'android.files.fav.dcim': { en: 'Camera (DCIM)' },
  'android.files.fav.pictures': { en: 'Pictures' },
  'android.files.fav.movies': { en: 'Movies' },
  'android.files.fav.documents': { en: 'Documents' },
  'android.files.fav.music': { en: 'Music' },
  'android.files.fav.androiddata': { en: 'Android/data' },
  'android.files.confirm_delete_title': { en: 'Delete?' },
  'android.files.confirm_delete_one': {
    en: 'Permanently delete "{name}" from the device?',
  },
  'android.files.confirm_delete_many': {
    en: 'Permanently delete {count} items from the device?',
  },
  'android.files.delete_recursive_warning': {
    en: 'Folders and their contents are deleted recursively.',
  },
  'android.files.rename_title': { en: 'Rename' },
  'android.files.new_folder_title': { en: 'New folder' },
  'android.files.new_folder_placeholder': { en: 'Folder name' },
  'android.files.upload_drop_hint': { en: 'Drop files here to upload to {path}' },
  'android.files.upload_started': { en: 'Uploading {name}' },
  'android.files.upload_done': { en: 'Uploaded {name}' },
  'android.files.upload_failed': { en: 'Upload failed: {name}' },
  'android.files.download_done': { en: 'Downloaded {name}' },
  'android.files.download_failed': { en: 'Download failed: {name}' },
  'android.files.transfer_panel': { en: 'Transfers' },
  'android.files.search_placeholder': { en: 'Filter files in this folder...' },
  'android.files.address_placeholder': { en: 'Enter path...' },
  'android.files.forbidden': { en: 'Operation not allowed on this path' },
};

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_m, k) => (params[k] !== undefined ? String(params[k]) : `{${k}}`));
}

export function t(key: string, params?: Record<string, string | number>): string {
  const entry = dict[key];
  if (!entry) return key;
  return interpolate(tr(entry.en), params);
}

export function useT(): (key: string, params?: Record<string, string | number>) => string {
  useLanguage();
  return t;
}
