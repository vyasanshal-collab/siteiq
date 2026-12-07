import json, sys
d = [i for i in json.load(open(sys.argv[1]))['items'] if not i['chapter'].startswith('0.')]
bad_line, bad_total, bad_say, checked_tot, checked_lines = [], [], [], 0, 0
for it in d:
    acc = 0.0; done = False
    for k, l in enumerate(it['lines']):
        if 'qty' in l and l['qty'] is not None and l['rate'] is not None and l['amount'] is not None:
            checked_lines += 1
            exp = l['qty'] * l['rate']
            if abs(exp - l['amount']) > max(1.0, 0.01 * abs(l['amount'])): bad_line.append((it['code'], l['description'][:40], l['qty'], l['rate'], l['amount']))
        if not done and l.get('amount') is not None and not (l.get('description') or '').upper().startswith('TOTAL'): acc += l['amount']
        if not done and (l.get('description') or '').upper().startswith('TOTAL') and l.get('amount') is not None and acc:
            checked_tot += 1; done = True
            if abs(acc - l['amount']) > 1.0: bad_total.append((it['code'], round(acc, 2), l['amount']))
        if (l.get('description') or '').lower() == 'say' and k and it['lines'][k-1].get('amount') is not None:
            p = it['lines'][k-1]['amount']
            if abs(p - l['amount']) > max(0.06, 0.001 * p) and abs(p - l['amount']) > 1: bad_say.append((it['code'], p, l['amount']))
print('items', len(d), '| lines checked', checked_lines, 'qty×rate mismatches', len(bad_line), '| totals checked', checked_tot, 'mismatches', len(bad_total), '| say mismatches', len(bad_say))
for x in [b for b in bad_line if not b[0].startswith("1.")][:25]: print(' L', x)
for x in bad_total[:15]: print(' T', x)
for x in bad_say[:10]: print(' S', x)
