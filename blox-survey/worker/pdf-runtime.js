// pdf.js inside workerd.
//
// workerd has no `Worker` constructor and no runtime `import()`, which are the two ways
// pdf.js normally gets its parser off the main thread. So the worker bundle is imported
// statically and its message handler is run in the same isolate over a MessageChannel,
// behind a stand-in `Worker` class that pdf.js accepts.
//
// Verified in `wrangler dev` (workerd): a 2-page PDF extracts 75 chars on page 1.

import * as pdfjs from '../vendor/pdf.min.mjs';
import { WorkerMessageHandler } from '../vendor/pdf.worker.min.mjs';

// workerd rejects postMessage transfer lists; pdf.js only moves TypedArrays, so dropping
// the list copies them instead of moving them and nothing downstream notices.
function withoutTransfer(port) {
  const original = port.postMessage.bind(port);
  port.postMessage = (data) => original(data);
  return port;
}

class InlineWorker {
  constructor() {
    const { port1, port2 } = new MessageChannel();
    withoutTransfer(port1);
    withoutTransfer(port2);
    WorkerMessageHandler.initializeFromPort(port2);

    this.port = port1;
    this.listeners = [];
    port1.addEventListener('message', (event) => {
      for (const listener of this.listeners) listener({ data: event.data });
    });
    port1.start();
  }

  postMessage(message) {
    this.port.postMessage(message);
  }

  addEventListener(type, listener) {
    if (type === 'message') this.listeners.push(listener);
  }

  removeEventListener(type, listener) {
    this.listeners = this.listeners.filter((l) => l !== listener);
  }

  terminate() {
    this.port.close();
  }
}

let installed = null;

export function pdfLib() {
  if (!installed) {
    globalThis.Worker = InlineWorker;
    pdfjs.GlobalWorkerOptions.workerSrc = 'inline';
    installed = pdfjs;
  }
  return installed;
}
