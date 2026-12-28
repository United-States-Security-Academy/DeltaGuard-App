// exceljs runs with newer unzipper / uuid versions than it asks for (security
// overrides in pnpm-workspace.yaml): the payroll workbook must still be written.
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

describe('exceljs', () => {
  it('writes a workbook that opens again with the same values', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Payroll');
    sheet.addRow(['Officer', 'Hours']);
    sheet.addRow(['Test Officer', 7.5]);
    const file = await book.xlsx.writeBuffer();

    const again = new ExcelJS.Workbook();
    await again.xlsx.load(file);
    expect(again.getWorksheet('Payroll')?.getRow(2).values).toEqual([
      undefined,
      'Test Officer',
      7.5,
    ]);
  });
});
