// Views render. They do not decide who may see a receipt. The data client
// either returns the rows the server already allowed, or (in this example)
// a memory stand-in of that response.
import { Http404 } from '../../storeys/http.js';
import { TemplateView } from '../../storeys/views/generic.js';

class ReceiptList extends TemplateView {
  templateName = 'receipts/list.html';
  target = '#main';

  async getContextData(request, { year, month }, ctx) {
    const receipts = await ctx.data.get('/api/receipts/');
    const shown = year ? receipts.filter((row) => row.month === `${year}-${month}`) : receipts;
    return { receipts: shown };
  }
}

class ReceiptDetail extends TemplateView {
  templateName = 'receipts/detail.html';
  target = '#main';

  async getContextData(request, { pk }, ctx) {
    const receipts = await ctx.data.get('/api/receipts/');
    const receipt = receipts.find((row) => row.id === pk);
    if (!receipt) throw new Http404();
    return { receipt };
  }
}

class ReceiptNote extends TemplateView {
  templateName = 'receipts/note.html';
  target = '#note';

  async getContextData(request, { pk }, ctx) {
    const receipts = await ctx.data.get('/api/receipts/');
    const receipt = receipts.find((row) => row.id === pk);
    if (!receipt) throw new Http404();
    return { receipt };
  }
}

export const list = ReceiptList.asView();
export const detail = ReceiptDetail.asView();
export const note = ReceiptNote.asView();
