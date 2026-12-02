"""Read the Incident Report workbook without executing Excel formulas or macros."""

from datetime import datetime, timedelta
import json
import posixpath
import re
import sys
from zipfile import BadZipFile, ZipFile
import xml.etree.ElementTree as ET

from import_excel import NS_MAIN, parse_excel_date, parse_excel_time

NAMES = dict(zip('ABCDEFGHIJKLMNOPQRSTUVW', (
    'site', 'inc', 'prb', 'vendor_number', 'po_status', 'customer', 'level', 'date',
    'time', 'location', 'case_summary', 'type', 'department', 'status', 'close_date',
    'issuer', 'last_update', 'action_taken', 'ir', 'follow_up', 'remark', 'ir_author',
    'quotation',
)))
HEADERS = (
    'site', 'inc number', 'prb', 'lik on number',
    'ef1 po status (ss or above follow up)', 'customer name', 'level', 'date',
    'time', 'location / tower / floor', 'case', 'type', 'dept', 'status',
    'close date', 'inc issuer', 'last update', 'action taken', 'ir', 'need follow up',
    'remark', 'ir written by', 'need quotation for replacement ? ( yes / no )',
)


def read_xml(book, member):
    if book.getinfo(member).file_size > 48 * 1024 * 1024:
        raise ValueError('A workbook component exceeds the supported size.')
    return ET.fromstring(book.read(member))


def text_runs(element):
    return ''.join(node.text or '' for node in element.iter(NS_MAIN + 't'))


def related_parts(book, part):
    folder, filename = posixpath.split(part)
    relation_path = posixpath.join(folder, '_rels', filename + '.rels')
    if relation_path not in book.namelist():
        return {}
    return {
        rel.get('Id'): (
            rel.get('Type', '').split('/')[-1],
            posixpath.normpath(posixpath.join(folder, rel.get('Target', ''))).lstrip('/'),
        )
        for rel in read_xml(book, relation_path)
        if rel.get('TargetMode') != 'External'
    }


def read_notes(book, sheet_part):
    notes = {}
    for kind, part in related_parts(book, sheet_part).values():
        if kind not in ('comments', 'threadedComment'):
            continue
        for node in read_xml(book, part).iter():
            if node.tag.split('}')[-1] not in ('comment', 'threadedComment'):
                continue
            addr = node.get('ref', '')
            row = re.search(r'\d+$', addr)
            if not row:
                continue
            message = ' '.join(
                item.text.strip() for item in node.iter()
                if item.tag.split('}')[-1] in ('t', 'text') and item.text
            )
            if kind == 'comments' and message.startswith('[Threaded comment]'):
                continue
            if message:
                notes.setdefault(int(row.group()), []).append({'cell': addr, 'text': message})
    return notes


def display_value(value, cell_type, name, date1904):
    if value is None or not value.strip():
        return value
    if name in ('date', 'close_date', 'last_update'):
        if cell_type == 'd':
            try:
                return datetime.fromisoformat(value).date().isoformat()
            except ValueError:
                return value
        if date1904 and cell_type == 'n':
            try:
                return (datetime(1904, 1, 1) + timedelta(days=float(value))).date().isoformat()
            except (ValueError, OverflowError):
                return value
        parsed, _ = parse_excel_date(value, 's' if cell_type != 'n' else 'n')
        return parsed or value
    if name == 'time':
        if cell_type == 'd':
            try:
                return datetime.fromisoformat(value).strftime('%H:%M')
            except ValueError:
                return value
        parsed, _ = parse_excel_time(value, 's' if cell_type != 'n' else 'n')
        return parsed or value
    return value


def sheet_path(sheet, relations):
    relation = next(value for key, value in sheet.attrib.items() if key.endswith('}id'))
    return relations[relation][1]


def read_report_cache(book, sheets, relations):
    caches = {}
    for name in ('All_Site_Report', 'Site_By_Site_Report'):
        if name not in sheets:
            continue
        cells = read_xml(book, sheet_path(sheets[name], relations)).iter(NS_MAIN + 'c')
        cache = {}
        for cell in cells:
            value = cell.findtext(NS_MAIN + 'v')
            if value is not None and cell.get('t', 'n') == 'n' and re.fullmatch(r'-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?', value):
                cache[cell.get('r')] = float(value)
        caches[name] = cache
    return caches


def read_incidents(path):
    with ZipFile(path) as book:
        workbook = read_xml(book, 'xl/workbook.xml')
        relations = related_parts(book, 'xl/workbook.xml')
        sheets = {node.get('name'): node for node in workbook.iter(NS_MAIN + 'sheet')}
        if 'All_Site' not in sheets:
            raise ValueError('The workbook needs an All_Site worksheet.')
        sheet_part = sheet_path(sheets['All_Site'], relations)
        shared_part = next((part for kind, part in relations.values() if kind == 'sharedStrings'), None)
        strings = [text_runs(si) for si in read_xml(book, shared_part)] if shared_part else []
        data = read_xml(book, sheet_part).find(NS_MAIN + 'sheetData')
        properties = workbook.find(NS_MAIN + 'workbookPr')
        date1904 = properties is not None and properties.get('date1904') in ('1', 'true')
        notes = read_notes(book, sheet_part)
        result = []
        header_seen = False
        for row in data:
            row_number = int(row.get('r'))
            raw = {}
            values = {}
            for cell in row:
                address = cell.get('r', '')
                name = NAMES.get(address.rstrip('0123456789'))
                if not name:
                    continue
                kind = cell.get('t', 'n')
                value = cell.findtext(NS_MAIN + 'v')
                if kind == 's' and value is not None:
                    value = strings[int(value)]
                if kind == 'inlineStr':
                    value = text_runs(cell)
                if value is None:
                    continue
                if cell.find(NS_MAIN + 'f') is not None:
                    raise ValueError(f'All_Site contains a formula at {address}. Replace it with its confirmed value before import.')
                raw[name] = {'value': value, 'type': kind}
                values[name] = display_value(value, kind, name, date1904) if row_number > 1 else value
            if row_number == 1:
                actual = [' '.join(values.get(key, '').lower().split()) for key in NAMES.values()]
                if actual != list(HEADERS):
                    raise ValueError('All_Site columns do not match the 23 Incident Report headers.')
                header_seen = True
            elif any(value.strip() for value in values.values()):
                result.append({'row': row_number, 'values': values, 'raw': raw, 'notes': notes.get(row_number, [])})
                if len(result) > 30000:
                    raise ValueError('Import supports up to 30,000 populated rows.')
        if not header_seen or not result:
            raise ValueError('All_Site needs a header and at least one incident row.')
        caches = read_report_cache(book, sheets, relations)
    return {'rows': result, 'report_cache': caches}


if __name__ == '__main__':
    try:
        print(json.dumps(read_incidents(sys.argv[1]), ensure_ascii=False))
    except (ValueError, OverflowError, KeyError, IndexError, StopIteration, TypeError, ET.ParseError, BadZipFile, OSError) as error:
        print(f'Could not read Incident Report. {error}', file=sys.stderr)
        sys.exit(1)
