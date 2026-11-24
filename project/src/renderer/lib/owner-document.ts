import { createContext, useContext } from 'react';

export const OwnerDocumentContext = createContext<Document | null>(null);

export function useOwnerDocument(): Document {
  return useContext(OwnerDocumentContext) ?? document;
}

export function useOwnerWindow(): Window {
  return useOwnerDocument().defaultView ?? window;
}

export function isDomNode(value: unknown): value is Node {
  return !!value && typeof (value as Node).nodeType === 'number' && typeof (value as Node).nodeName === 'string';
}

export function isDomElement(value: unknown): value is Element {
  return isDomNode(value) && value.nodeType === 1;
}

export function isTextEntry(value: unknown): boolean {
  if (!isDomElement(value)) return false;
  const name = value.nodeName;
  return name === 'INPUT' || name === 'TEXTAREA' || name === 'SELECT' || (value as HTMLElement).isContentEditable === true;
}
