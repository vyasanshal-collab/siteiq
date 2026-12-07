"""Parse CPWD DAR 2023 (pdftotext -layout output) into SiteIQ's DAR JSON format.
Usage: python3 parse_dar.py v1.txt v2.txt out.json
"""
import json, re, sys

NUM = r'-?\d[\d,]*\.?\d*'
DEC = r'-?\d[\d,]*\.\d+'
RE_PAGE = re.compile(r'^\s*(\d+\s+)?(SUB\s*HEAD|BASIC\s*rATES|BASIC\s*RATES)\s*:.*?(\s+\d+)?\s*$', re.I)
RE_SH_START = re.compile(r'^\s*SUB\s*HEAD\s*:\s*(\d+)\.0\s*$', re.I)
RE_ITEM = re.compile(r'^\s{0,12}(\d{1,2}\.\d{1,3}[A-Z]?(?:\.[A-Z]?\d{1,3}[A-Z]?){0,3})\.?\s{2,}(\S.*)$')
RE_ITEM1 = re.compile(r'^\s{0,1}(\d{1,2}\.\d{1,3}[A-Z]?(?:\.[A-Z]?\d{1,3}[A-Z]?){1,3})\s(\S.*)$')
RE_LINE = re.compile(r'^\s{0,12}(\d{4}|\d{1,2}\.\d{1,3}[A-Z]?(?:\.[A-Z]?\d{1,3}[A-Z]?){0,3})\s{2,}(\S.*)$')
RE_TRAIL3 = re.compile(r'^(.*?)\s+(' + NUM + r')\s+(' + NUM + r')\s+(' + NUM + r')\s*(?:[A-Z]\b)?\s*[`₹]?\s*$')
RE_SECTION = re.compile(r'^\s{2,}([A-Z][A-Z &/,.()-]{2,40})\s*$')
RE_HEADER = re.compile(r'^\s*Code\s+Description\s+Unit', re.I)
RE_DETAILS = re.compile(r'^\s*Details of cost\s+(?:for|of)\s+(.*?)\s*$', re.I)
RE_SAY = re.compile(r'^\s*Say\s+(' + NUM + r')\s*[`₹]?\s*$')
RE_COST1 = re.compile(r'^\s*(?:Cost|Rate)\s+(?:per\s+(?:one\s+|1(?:\.0+)?(?![\d.])\s*)?|(?:of|for)\s+(?:one\s+|1(?:\.0+)?(?![\d.])\s*))(.*?)\s{2,}(' + NUM + r')\s*$', re.I)
RE_COSTLBL = re.compile(r'^\s*(?:Cost|Rate)\s+(?:per\s+(?:one\s+|1(?:\.0+)?(?![\d.])\s*)?|(?:of|for)\s+(?:one\s+|1(?:\.0+)?(?![\d.])\s*))(.*?)\s*$', re.I)
RE_UNITLBL = re.compile(r'^\s*(?:Cost|Rate)\s+(?:(?:of|on|for)\s+)?(?:per\s+|each\b|one\s+|1(?:\.0+)?(?![\d.])\s*)(.*?)\.?\s*$', re.I)
RE_NUMONLY = re.compile(r'^\s{20,}(' + DEC + r')\s*(?:([A-Z])\b)?\s*[`₹]?\s*$')
RE_SUMMARY = re.compile(r'^\s*(\S.*?)\s{2,}(' + DEC + r')\s*([A-Z])?\s*[`₹]?\s*$')
RE_BASIC = re.compile(r'^\s{0,8}(\d{4})\s{2,}(\S.*?)\s{2,}(\S(?:.*?\S)?)\s{2,}(' + NUM + r')\s*$')

def key(code):
    out = []
    for p in code.split('.'):
        m = re.match(r'([A-Z]?)(\d+)([A-Z]?)', p); out.append((m.group(1), int(m.group(2)), m.group(3)))
    return tuple(out)

def f(x):
    try: return float(x.replace(',', ''))
    except Exception: return None

UNIT_MAP = {'sqm': 'sqm', 'sq.m': 'sqm', 'sq m': 'sqm', 'square metre': 'sqm', 'cum': 'cum', 'cu.m': 'cum', 'cu m': 'cum', 'cubic metre': 'cum',
  'metre': 'metre', 'm': 'metre', 'mtr': 'metre', 'rm': 'metre', 'running metre': 'metre', 'kg': 'kg', 'kilogram': 'kg', 'no': 'no', 'nos': 'no', 'number': 'no', 'each': 'each',
  'quintal': 'quintal', 'tonne': 'tonne', 'litre': 'litre', 'km': 'km', 'day': 'day', 'hour': 'hour', 'joint': 'joint'}
def norm_unit(u):
    u = re.sub(r'\s+', ' ', u.strip().rstrip('.:').strip())
    k = u.lower().rstrip('.')
    if k in UNIT_MAP: return UNIT_MAP[k]
    m = re.match(r'^(m|metre|mtr)\.?\s+(length|of)\b', k)
    if m: return 'metre'
    return u

def clean_lines(text):
    out = []
    for ln in text.split('\n'):
        ln = ln.replace('\f', '').rstrip()
        if not ln.strip(): out.append(''); continue
        if re.fullmatch(r'\s*[.\s]+', ln): continue          # decorative dots
        if RE_PAGE.match(ln) and not RE_SH_START.match(ln): continue
        if re.fullmatch(r'\s*\d{1,4}\s*', ln): continue      # bare page numbers
        out.append(ln)
    return out

def parse_basic(lines, items):
    chapter = None; cur = None
    for ln in lines:
        m = re.match(r'^\s*(0\.[123])\s+(HIRE CHARGES.*|LABOUR|MATERIALS)\s*$', ln)
        if m: chapter = f'{m.group(1)} BASIC RATES – {m.group(2).title()}'; continue
        if RE_SH_START.match(ln): break
        if not chapter: continue
        b = RE_BASIC.match(ln)
        if b:
            cur = {'code': b.group(1), 'chapter': chapter, 'description': b.group(2).strip(), 'unit': norm_unit(b.group(3)), 'rate': f(b.group(4)), 'lines': [], '_basic': True}
            items.append(cur); continue
        if cur and re.match(r'^\s{8,14}\S', ln) and not re.search(NUM + r'\s*$', ln) and len(ln.strip()) < 90 and 'Code' not in ln and 'as on' not in ln and 'just before' not in ln and 'No.' != ln.strip():
            cur['description'] += ' ' + ln.strip()
        elif not ln.strip():
            cur = None

def parse_items(lines, items, stats):
    chapter = None; texts = {}; cur = None; pending = None; section = None; desc_target = None; last = None
    i = 0
    def finish():
        nonlocal cur
        if cur and (cur['rate'] is not None or cur['lines']):
            items.append(cur)
        cur = None
    while i < len(lines):
        ln = lines[i]; i += 1
        sh = RE_SH_START.match(ln)
        if sh:
            finish(); desc_target = None
            name = ''
            while i < len(lines) and not lines[i].strip(): i += 1
            if i < len(lines): name = lines[i].strip(); i += 1
            while i < len(lines) and lines[i].strip() and not RE_ITEM.match(lines[i]) and len(lines[i].strip()) < 40 and lines[i].strip().isupper() and lines[i].strip() != name:
                name += ' ' + lines[i].strip(); i += 1
            chapter = f'{sh.group(1)} {name.title()}'; last = None
            continue
        if not chapter: continue
        if RE_HEADER.match(ln): desc_target = None; continue
        it = RE_ITEM.match(ln) or RE_ITEM1.match(ln)
        if it and not RE_TRAIL3.match(ln) and not (cur and cur.get('_in_analysis') and RE_SUMMARY.match(ln)):
            code, t = it.group(1), it.group(2).strip()
            is_ref = bool(re.search(r'rate as per|as per item', t, re.I)) or (last is not None and key(code) <= last)
            if code.split('.')[0] == chapter.split(' ')[0] and not is_ref:
                last = key(code)
                finish()
                texts[code] = t
                cur = {'code': code, 'chapter': chapter, 'description': None, 'unit': None, 'rate': None, 'basis_qty': None, 'basis_unit': None, 'lines': []}
                desc_target = code; section = None; pending = None
                continue
        if cur is None: continue
        # description continuation (before the analysis table starts)
        if desc_target and not cur.get('_in_analysis'):
            if ln.strip() and not RE_DETAILS.match(ln) and not RE_LINE.match(ln):
                texts[desc_target] += ' ' + ln.strip(); continue
            if not ln.strip(): continue
        d = RE_DETAILS.match(ln)
        if d:
            desc_target = None; cur['_in_analysis'] = True
            m = re.match(r'(' + NUM + r')\s*(.*)$', d.group(1))
            if m and cur['basis_qty'] is None:
                cur['basis_qty'] = f(m.group(1)); cur['basis_unit'] = norm_unit(m.group(2))
            cur['lines'].append({'description': 'Details of cost for ' + d.group(1).strip()})
            continue
        if not ln.strip(): continue
        cur['_in_analysis'] = True; desc_target = None
        no = RE_NUMONLY.match(ln)
        if no and not pending and cur['lines'] and cur['lines'][-1].get('amount') is None and 'qty' not in cur['lines'][-1]:
            last_l = cur['lines'][-1]; last_l['amount'] = f(no.group(1))
            if no.group(2): last_l['description'] += f' ({no.group(2)})'
            if last_l['description'].strip().lower() == 'say': cur['rate'] = last_l['amount']
            cl = RE_COSTLBL.match(last_l['description'])
            if cl: cur['unit'] = norm_unit(cl.group(1))
            continue
        s = RE_SAY.match(ln)
        if s:
            cur['rate'] = f(s.group(1)); cur['lines'].append({'description': 'Say', 'amount': cur['rate']}); continue
        lm = RE_LINE.match(ln)
        if lm or pending:
            body = (pending + ' ' + ln.strip()) if pending and not lm else None
            if lm:
                if pending: stats['orphan'] += 1; stats.setdefault('orph', []).append(pending.strip()[:110])
                code, rest = lm.group(1), lm.group(2)
            else:
                code, rest = pending_code, body[len(pending):].strip()
                rest = pending_text + '  ' + rest if False else rest
            t3 = RE_TRAIL3.match(rest)
            if t3:
                head = t3.group(1)
                parts = re.split(r'\s{2,}', head.strip())
                if len(parts) >= 2: desc_, unit = ' '.join(parts[:-1]), parts[-1]
                else:
                    mm = re.match(r'(.*\S)\s+(\S+)$', head.strip()); desc_, unit = (mm.group(1), mm.group(2)) if mm else (head.strip(), '')
                if not lm and pending:
                    if len(parts) == 1 and len(head.strip()) <= 12: desc_, unit = pending_text, head.strip()
                    else: desc_ = pending_text + ' ' + desc_
                cur['lines'].append({'section': section, 'code': code, 'description': desc_.strip(), 'unit': norm_unit(unit), 'qty': f(t3.group(2)), 'rate': f(t3.group(3)), 'amount': f(t3.group(4))})
                pending = None
            else:
                if lm:
                    pending = ln; pending_code = code; pending_text = rest.strip()
                else:
                    pending_text += ' ' + ln.strip()
            continue
        t3n = RE_TRAIL3.match(ln)
        if t3n and cur.get('_in_analysis'):
            head = t3n.group(1).strip(); parts = re.split(r'\s{2,}', head)
            desc_, unit = (' '.join(parts[:-1]), parts[-1]) if len(parts) >= 2 else (head, '')
            cur['lines'].append({'section': section, 'code': None, 'description': desc_, 'unit': norm_unit(unit), 'qty': f(t3n.group(2)), 'rate': f(t3n.group(3)), 'amount': f(t3n.group(4))})
            continue
        sec = RE_SECTION.match(ln)
        if sec and not re.search(r'\d', ln):
            section = sec.group(1).strip().title(); continue
        c1 = RE_COST1.match(ln)
        if c1:
            cur['unit'] = norm_unit(c1.group(1))
            cur['lines'].append({'description': ln.strip().rsplit(None, 1)[0].strip(), 'amount': f(c1.group(2))}); continue
        sm = RE_SUMMARY.match(ln)
        if sm:
            label = sm.group(1).strip() + (f' ({sm.group(3)})' if sm.group(3) else '')
            cur['lines'].append({'description': label, 'amount': f(sm.group(2))}); continue
        cur['lines'].append({'description': ln.strip()})
    finish()
    return texts

def build(files):
    items, stats, alltexts = [], {'orphan': 0}, {}
    for fn in files:
        lines = clean_lines(open(fn, encoding='utf8').read())
        if 'v1' in fn: parse_basic(lines, items)
        before = len(items)
        texts = {}
        # parse_items returns texts per chapter; collect all to build hierarchy
        t = parse_items(lines, items, stats)
        alltexts.update(t)
    # full description = ancestors' text + own text
    for it in items:
        if it.get('_basic'): it.pop('_basic'); continue
        code = it['code']; parts = code.split('.'); chain = []
        for k in range(2, len(parts) + 1):
            c = '.'.join(parts[:k])
            if c in alltexts: chain.append(alltexts[c])
        it['description'] = ' '.join(chain) or code
        it.pop('_in_analysis', None)
        # join wrapped "Cost of ..." labels with the next line that carries the amount
        merged = []
        for l in it['lines']:
            if merged and l.get('amount') is not None and 'qty' not in l and merged[-1].get('amount') is None and 'qty' not in merged[-1] \
               and re.match(r'^(Cost|Rate)\b', merged[-1].get('description') or '', re.I):
                merged[-1]['description'] += ' ' + l['description']; merged[-1]['amount'] = l['amount']
            else: merged.append(l)
        merged2 = []
        for l in merged:
            p_ = merged2[-1] if merged2 else None
            if p_ and 'qty' not in l and 'qty' not in p_ and p_.get('amount') is None and l.get('description') and (l['description'][:1].islower() or l['description'][:1] == '('):
                sep = '' if p_['description'].endswith('-') else ' '
                p_['description'] = (p_['description'][:-1] if sep == '' else p_['description']) + sep + l['description']
                if l.get('amount') is not None: p_['amount'] = l['amount']
            else: merged2.append(l)
        for l in merged2:
            if 'qty' in l:
                c = l.get('code') or ''
                if c == '9999': l['section'] = 'Sundries'
                elif re.fullmatch(r'00\d\d', c): l['section'] = 'Machinery / hire'
                elif re.fullmatch(r'01\d\d', c): l['section'] = 'Labour'
                elif re.fullmatch(r'\d{4}', c): l['section'] = 'Material'
                elif '.' in c: l['section'] = 'Other DAR items'
                else: l['section'] = l.get('section') or 'Other'
            l['description'] = re.sub(r'(\w)- (\w)', r'\1\2', l.get('description') or '') if l.get('description') else l.get('description')
        it['lines'] = merged2
        lab = None
        for k, l in enumerate(it['lines']):
            if (l.get('description') or '').strip().lower() == 'say' and k > 0:
                prev = it['lines'][k - 1]
                if prev.get('amount') is not None and 'qty' not in prev: lab = prev['description']
        if lab:
            m = re.match(r'^\s*(?:extra\s+)?(?:cost|rate)\s*(?:(?:of|on|for)\s*)?(?:per\s+)?(?:one\s+|1(?:\.0+)?(?![\d.])\s*)?(.*?)\.?\s*$', lab, re.I)
            if m:
                u = m.group(1).strip()
                if re.match(r'^each\b', u, re.I) or not u: u = 'each' if re.search(r'each', lab, re.I) or not u else u
                if u: it['unit'] = norm_unit(u)
        if not it['unit']:
            for l in reversed(it['lines']):
                m = RE_UNITLBL.match(l.get('description') or '')
                if m and l.get('amount') is not None: it['unit'] = norm_unit(m.group(1)) or ('each' if re.search(r'\beach\b', l['description'], re.I) else None); break
        if not it['unit']:
            for l in reversed(it['lines']):
                m = re.match(r'^\s*(?:Cost|Rate)\s+(?:of|on|for)\s*(\d.*?)\.?\s*$', l.get('description') or '', re.I)
                if m and l.get('amount') is not None and 'qty' not in l:
                    u = m.group(1); mm = re.match(r'^1(?:\.0+)?\s*(\D.*)$', u)
                    it['unit'] = norm_unit(mm.group(1)) if mm else u; break
        if it['rate'] is None:
            for l in reversed(it['lines']):
                cl = RE_COSTLBL.match(l.get('description') or '')
                if cl and l.get('amount') is not None and 'qty' not in l:
                    it['rate'] = l['amount']; it['unit'] = it['unit'] or norm_unit(cl.group(1)); break
        if not it['unit'] and it.get('basis_unit'): it['unit'] = it['basis_unit']
    return items, stats

if __name__ == '__main__':
    *ins, out = sys.argv[1:]
    items, stats = build(ins)
    # de-duplicate codes (keep first)
    seen, final = set(), []
    for it in items:
        if it['code'] in seen: stats.setdefault('dup', []).append(it['code']); continue
        seen.add(it['code']); final.append(it)
    json.dump({'edition': 'CPWD DAR 2023 (Civil)', 'source': 'CPWD Analysis of Rates for Delhi 2023, Vol. I & II (corrections until 10-11-2023)', 'items': final}, open(out, 'w'), ensure_ascii=False)
    print(len(final), 'items;', 'orphans', stats['orphan'], 'dups', len(stats.get('dup', [])), stats.get('dup', [])[:20])
