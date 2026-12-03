import ExcelJS from 'exceljs';
import { ZipArchive } from 'archiver';
import { stringify } from 'csv-stringify/sync';
import type { exportData } from '../administration/index.js';
import type { FileStorage } from '../../storage/index.js';

export const safeCell = (value: unknown) => {
  const text =
    value instanceof Date
      ? value.toISOString()
      : typeof value === 'object' && value !== null
        ? JSON.stringify(value)
        : String(value ?? '');
  return /^[\s]*[=+@\-\t\r\n]/.test(text) ? "'" + text : text;
};
export async function zip(entries: { name: string; data: Uint8Array | string }[]) {
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((resolve, reject) => {
    archive.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    archive.on('error', reject);
  });
  for (const entry of entries) archive.append(Buffer.from(entry.data), { name: entry.name });
  await archive.finalize();
  return completed;
}
export async function renderExport(
  data: Awaited<ReturnType<typeof exportData>>,
  formats: string[],
  storage: FileStorage,
  checkpoint: () => Promise<void>,
) {
  const artifacts: { type: 'CSV' | 'XLSX' | 'ZIP'; name: string; data: Uint8Array }[] = [];
  const csv: { name: string; data: string }[] = [];
  const workbook = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(data.datasets)) {
    await checkpoint();
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    if (formats.includes('CSV'))
      csv.push({
        name: name + '.csv',
        data: stringify([columns, ...rows.map((row) => columns.map((key) => safeCell(row[key])))], {
          bom: true,
          delimiter: ';',
        }),
      });
    if (formats.includes('XLSX')) {
      const sheet = workbook.addWorksheet(name);
      sheet.columns = columns.map((key) => ({ header: key, key, width: 24 }));
      for (const row of rows)
        sheet.addRow(
          columns.map((key) =>
            row[key] instanceof Date || typeof row[key] === 'number'
              ? row[key]
              : safeCell(row[key]),
          ),
        );
      sheet.getRow(1).font = { bold: true };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
    }
  }
  if (formats.includes('CSV'))
    artifacts.push({ type: 'CSV', name: 'Таблицы-CSV.zip', data: await zip(csv) });
  if (formats.includes('XLSX'))
    artifacts.push({
      type: 'XLSX',
      name: 'Данные.xlsx',
      data: Buffer.from(await workbook.xlsx.writeBuffer()),
    });
  const entries: { name: string; data: Uint8Array | string }[] = [];
  const missing: string[] = [];
  for (const file of data.attachments) {
    await checkpoint();
    const name =
      'ticket_' +
      file.ticket_id +
      '/' +
      file.id +
      '-' +
      String(file.original_filename)
        .replace(/[^\p{L}\p{N}._ -]/gu, '_')
        .slice(0, 130);
    try {
      entries.push({ name, data: await storage.download(file.storage_key) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      missing.push(name);
    }
  }
  if (missing.length) entries.push({ name: 'Отсутствующие-файлы.txt', data: missing.join('\n') });
  entries.push({
    name: 'README.txt',
    data: 'Вложения организации. Табличные данные доступны отдельными файлами задания.',
  });
  artifacts.push({ type: 'ZIP', name: 'Вложения.zip', data: await zip(entries) });
  return artifacts;
}
