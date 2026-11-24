import { browserWebUrl } from './web-url';

export function createTerminalLinkHandler(options: {
  hasSelection: () => boolean;
  open: (url: string) => unknown;
}): (event: MouseEvent, uri: string) => void {
  return (event, uri) => {
    if (event.button !== 0 || event.altKey || event.defaultPrevented || options.hasSelection()) return;
    event.preventDefault();
    const url = browserWebUrl(uri);
    if (url) options.open(url);
  };
}
