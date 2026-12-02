# Makes made-up Knowledge Bank documents in layouts the reader had no rules for (Dec 2026), to measure how it copes
# with new, unknown formats: Q&A summaries, boxed tables with other wordings, label-above-value cards, an "at a glance"
# table (labels in a row, values under them), bilingual (English + Chinese) labels, a three-column brochure, a summary
# that states no ages, and rate sheets with ages across the top, age bands, one table per gender/smoker, abbreviated
# Excel headings. Scanned copies (tilted, sideways, upside down) are made from some of them.
# Every insurer and plan here is invented; each page says "SAMPLE (made up)".
# Usage: python3 tests/kb-extract/unseen/make-unseen.py <out folder>   (reportlab, Pillow, pdftoppm; openpyxl optional)
import json, math, os, random, subprocess, sys, tempfile
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from PIL import Image, ImageFilter

out = sys.argv[1] if len(sys.argv) > 1 else 'unseen-docs'
os.makedirs(out, exist_ok=True)
CJK = '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'
if os.path.exists(CJK):
    pdfmetrics.registerFont(TTFont('WQY', CJK, subfontIndex=0))
W, H = A4


def wrap(c, text, font, size, width):
    words, lines, cur = text.split(' '), [], ''
    for w in words:
        t = (cur + ' ' + w).strip()
        if c.stringWidth(t, font, size) <= width or not cur:
            cur = t
        else:
            lines.append(cur); cur = w
    if cur: lines.append(cur)
    return lines


def footer(c, name, n):
    c.setFont('Helvetica', 7)
    c.drawString(50, 30, f'{name}  |  SAMPLE (made up) for reader tests')
    c.drawRightString(W - 50, 30, f'Page {n}')


# ---------- S1: questions as headings (Q&A) ----------
def s1(path):
    c = canvas.Canvas(path, pagesize=A4)
    qa = [
        ('What is this plan?', 'Tembusu TermGuard is a non-participating term insurance plan that pays a lump sum if the insured dies or is diagnosed with a terminal illness during the policy term.'),
        ('Who can be insured?', 'Singapore Citizens, Permanent Residents and holders of a valid Employment Pass or S Pass living in Singapore.'),
        ('How old must the insured be?', 'Between 19 and 60 years old (age next birthday) when the policy starts.'),
        ('How long am I covered for?', 'You can choose cover to age 65, 70 or 75.'),
        ('In what currency is the policy?', 'The policy is available in Singapore dollars (SGD) only.'),
        ('How much cover can I buy?', 'The minimum sum assured is S$100,000 and the maximum is S$3,000,000, subject to underwriting.'),
        ('How long do I pay premiums?', 'Premiums are payable for the whole policy term.'),
        ('How often can I pay?', 'Monthly, quarterly, half-yearly or yearly.'),
        '--page--',
        ('What happens if the insured dies?', 'We pay 100% of the sum assured in one lump sum.'),
        ('What if the insured is terminally ill?', 'We pay the sum assured in advance, in one lump sum, and the policy ends.'),
        ('Is total and permanent disability covered?', 'Yes, before age 70: we pay the sum assured in one lump sum and the policy ends.'),
        ('Are the premium rates guaranteed?', 'No. The premium rates are not guaranteed and we may revise them with 30 days written notice.'),
        ('Does the plan have a cash value?', 'No. This plan has no cash value.'),
        ('Can I cancel the policy?', 'Yes. You have 14 days from receiving the policy to cancel it for a refund of the premiums paid, less medical costs.'),
        ('What if I miss a premium?', 'You have a grace period of 30 days to pay it. The policy lapses if it is not paid by then.'),
        ('What is not covered?', 'Suicide within one year of the start or reinstatement of the policy, and pre-existing conditions.'),
    ]
    page = 1
    c.setFont('Helvetica-Bold', 20); c.drawString(50, 790, 'Tembusu TermGuard')
    c.setFont('Helvetica', 11); c.drawString(50, 770, 'PRODUCT SUMMARY')
    c.setFont('Helvetica', 9); c.drawString(50, 755, 'Issued by Tembusu Life Assurance Pte. Ltd.')
    y = 720
    for item in qa:
        if item == '--page--':
            footer(c, 'Tembusu TermGuard', page); c.showPage(); page += 1; y = 790; continue
        q, a = item
        c.setFont('Helvetica-Bold', 11); c.drawString(50, y, q); y -= 16
        c.setFont('Helvetica', 10)
        for l in wrap(c, a, 'Helvetica', 10, W - 100):
            c.drawString(50, y, l); y -= 13
        y -= 12
    footer(c, 'Tembusu TermGuard', page); c.save()


# ---------- S2: boxed table, other wordings ----------
def s2(path):
    c = canvas.Canvas(path, pagesize=A4)
    rows = [
        ('Plan type', 'Level term life insurance, non-participating'),
        ('Insurance company', 'Harbourline Assurance Ltd'),
        ('Eligibility (age next birthday)', '18 to 65'),
        ('Nationality / residence', 'Singapore Citizens and Permanent Residents'),
        ('Policy currency', 'SGD and USD'),
        ('Coverage period', 'To age 65, 75 or 85'),
        ('Benefit amount', 'Minimum S$50,000; maximum S$10,000,000'),
        ('Mode of premium payment', 'Annual, half-yearly, quarterly or monthly (GIRO)'),
        ('Premium term', 'Same as the coverage period'),
        ('Death', '100% of the Benefit amount'),
        ('Terminal illness', '100% of the Benefit amount, paid in advance'),
        ('Total and permanent disability', '100% of the Benefit amount, before age 70'),
        ('Underwriting', 'Full medical underwriting'),
        ('Premium guarantee', 'Premiums are not guaranteed'),
        ('Surrender value', 'None'),
        ('Free-look', '14 days from receipt of the policy'),
        ('Grace', '30 days'),
    ]
    c.setFont('Helvetica-Bold', 16); c.drawString(50, 790, 'PRODUCT SUMMARY')
    c.setFont('Helvetica-Bold', 13); c.drawString(50, 770, 'Harbourline LevelTerm Plus')
    y = 740
    for label, val in rows:
        c.setFillColorRGB(0.9, 0.93, 0.97); c.rect(50, y - 8, 170, 22, fill=1, stroke=0); c.setFillColorRGB(0, 0, 0)
        c.rect(50, y - 8, W - 100, 22, fill=0, stroke=1); c.line(220, y - 8, 220, y + 14)
        c.setFont('Helvetica-Bold', 9); c.drawString(56, y, label)
        c.setFont('Helvetica', 9); c.drawString(228, y, val)
        y -= 22
    footer(c, 'Harbourline LevelTerm Plus', 1); c.save()


# ---------- S3: cards, label above value, two cards per row ----------
def s3(path):
    c = canvas.Canvas(path, pagesize=A4)
    cards = [
        ('ENTRY AGE', '17 - 64 years (age last birthday)'), ('CURRENCY', 'Singapore Dollar'),
        ('SUM ASSURED', 'From S$75,000 up to S$2,000,000'), ('COVERAGE', 'Up to age 85'),
        ('PREMIUM PAYMENT TERM', 'Level premiums throughout the policy term'), ('PAYMENT FREQUENCY', 'Yearly or monthly'),
        ('DEATH BENEFIT', '100% of the sum assured'), ('TERMINAL ILLNESS BENEFIT', 'Sum assured paid in advance'),
        ('CRITICAL ILLNESS', 'Not covered (available as a rider)'), ('CASH VALUE', 'This plan has no cash value'),
        ('FREE-LOOK PERIOD', '14 days'), ('GRACE PERIOD', '30 days'),
    ]
    c.setFont('Helvetica-Bold', 18); c.drawString(50, 790, 'MC Protect Term')
    c.setFont('Helvetica', 10); c.drawString(50, 772, 'Product Summary  -  Meridian Crest Life Insurance Ltd')
    y = 730
    for i in range(0, len(cards), 2):
        for k, (label, val) in enumerate(cards[i:i + 2]):
            x = 50 + k * 260
            c.setStrokeColorRGB(0.7, 0.7, 0.7); c.roundRect(x, y - 30, 240, 48, 6); c.setStrokeColorRGB(0, 0, 0)
            c.setFont('Helvetica-Bold', 8); c.drawString(x + 10, y + 4, label)
            c.setFont('Helvetica', 10); c.drawString(x + 10, y - 14, val)
        y -= 62
    footer(c, 'MC Protect Term', 1); c.save()


# ---------- S4: "plan at a glance" table: labels across, values under ----------
def s4(path):
    c = canvas.Canvas(path, pagesize=A4)
    c.setFont('Helvetica-Bold', 18); c.drawString(50, 790, 'Bayfront Term 100')
    c.setFont('Helvetica', 10); c.drawString(50, 772, 'Product Summary | Bayfront Mutual Insurance Ltd')
    c.setFont('Helvetica-Bold', 12); c.drawString(50, 740, 'Plan at a glance')
    heads = ['Entry age (ANB)', 'Policy term', 'Premium term', 'Sum assured', 'Currency']
    vals = ['1 - 70', 'To age 100', '10 or 20 years', 'S$100,000 minimum', 'SGD, USD']
    xs = [50, 150, 245, 345, 465]
    c.setFillColorRGB(0.1, 0.2, 0.4); c.rect(50, 712, W - 100, 18, fill=1, stroke=0); c.setFillColorRGB(1, 1, 1)
    c.setFont('Helvetica-Bold', 9)
    for x, h in zip(xs, heads): c.drawString(x + 4, 718, h)
    c.setFillColorRGB(0, 0, 0); c.setFont('Helvetica', 9)
    for x, v in zip(xs, vals): c.drawString(x + 4, 698, v)
    c.rect(50, 692, W - 100, 38)
    y = 660
    paras = [
        ('Death Benefit', 'We pay the sum assured when the life assured dies while the policy is in force.'),
        ('Terminal Illness Benefit', 'We pay the sum assured in advance if the life assured is diagnosed with a terminal illness.'),
        ('Total and Permanent Disability Benefit', 'We pay the sum assured if the life assured becomes totally and permanently disabled before age 70.'),
        ('Underwriting', 'Simplified underwriting: three health questions, no medical examination.'),
        ('Are premiums guaranteed?', 'Premium rates are not guaranteed.'),
        ('Free-look period', 'You may cancel the policy within 14 days of receiving it.'),
    ]
    for h, t in paras:
        c.setFont('Helvetica-Bold', 11); c.drawString(50, y, h); y -= 15
        c.setFont('Helvetica', 10)
        for l in wrap(c, t, 'Helvetica', 10, W - 100): c.drawString(50, y, l); y -= 13
        y -= 10
    footer(c, 'Bayfront Term 100', 1); c.save()


# ---------- S5: bilingual labels (English + Chinese) ----------
def s5(path):
    c = canvas.Canvas(path, pagesize=A4)
    rows = [
        ('Product Name 产品名称', 'Kallang SecureTerm'),
        ('Insurer 保险公司', 'Kallang Life Insurance Pte Ltd'),
        ('Entry Age 投保年龄', '18 - 60 (age next birthday)'),
        ('Policy Currency 保单货币', 'SGD'),
        ('Sum Assured 保额', 'S$50,000 - S$1,500,000'),
        ('Policy Term 保障期', '10 years, 20 years or to age 70'),
        ('Premium Payment Mode 缴费方式', 'Monthly, quarterly, half-yearly, yearly'),
        ('Death Benefit 身故赔偿', '100% of the Sum Assured'),
        ('Terminal Illness 末期疾病', '100% of the Sum Assured, paid in advance'),
        ('Free Look Period 冷静期', '14 days from the date you receive the policy'),
        ('Grace Period 宽限期', '30 days'),
    ]
    c.setFont('Helvetica-Bold', 16); c.drawString(50, 790, 'Product Summary')
    c.setFont('WQY', 12); c.drawString(50, 770, '产品概要')
    y = 740
    for label, val in rows:
        c.setFont('WQY', 9); c.drawString(56, y, label)
        c.setFont('Helvetica', 9); c.drawString(250, y, val)
        c.line(50, y - 7, W - 50, y - 7)
        y -= 22
    footer(c, 'Kallang SecureTerm', 1); c.save()


# ---------- S6: three-column brochure ----------
def s6(path):
    c = canvas.Canvas(path, pagesize=A4)
    c.setFont('Helvetica-Bold', 20); c.drawString(50, 790, 'Orchid FlexiTerm')
    c.setFont('Helvetica', 10); c.drawString(50, 772, 'Product Summary  ·  Orchid Life Assurance Ltd')
    cols = [
        [('Key features', None), ('Entry age', 'The life assured must be 18 to 55 years old, age next birthday, when the policy starts.'),
         ('Policy currency', 'The policy is available in SGD only.'), ('Sum assured', 'Minimum S$200,000. There is no maximum, subject to underwriting.')],
        [('Your benefits', None), ('Death benefit', 'We pay 100% of the sum assured if the life assured dies during the policy term.'),
         ('Terminal illness benefit', 'We pay 100% of the sum assured in advance on diagnosis of a terminal illness.'),
         ('Coverage term', 'Cover lasts for 10, 15 or 20 years, as you choose.')],
        [('Good to know', None), ('Premium rates', 'Premium rates are guaranteed for the whole policy term.'),
         ('Free-look period', 'You may cancel the policy within 14 days of receiving it.'),
         ('Grace period', 'A grace period of 30 days applies to each premium.')],
    ]
    colw = (W - 100 - 40) / 3
    for k, col in enumerate(cols):
        x = 50 + k * (colw + 20)
        y = 730
        for h, t in col:
            if t is None:
                c.setFont('Helvetica-Bold', 13); c.drawString(x, y, h); y -= 22; continue
            c.setFont('Helvetica-Bold', 10); c.drawString(x, y, h); y -= 14
            c.setFont('Helvetica', 9)
            for l in wrap(c, t, 'Helvetica', 9, colw): c.drawString(x, y, l); y -= 12
            y -= 12
    footer(c, 'Orchid FlexiTerm', 1); c.save()


# ---------- S7: states no entry ages, owner age only; "$" amounts ----------
def s7(path):
    c = canvas.Canvas(path, pagesize=A4)
    c.setFont('Helvetica-Bold', 18); c.drawString(50, 790, 'Product Summary')
    lines = [
        ('Product name:', 'Kestrel Term Saver'),
        ('Insurer:', 'Kestrel Life Assurance Ltd'),
        ('Policy owner:', 'The policy owner must be at least 18 years old.'),
        ('Coverage term:', 'Up to age 99.'),
        ('Policy currency:', 'Singapore Dollars'),
        ('Death benefit:', '100% of the sum assured.'),
        ('Terminal illness benefit:', '100% of the sum assured, paid in advance.'),
        ('Cash value:', 'This plan has no cash value.'),
        ('Free-look period:', '14 days.'),
    ]
    y = 750
    for a, b in lines:
        c.setFont('Helvetica-Bold', 10); c.drawString(50, y, a)
        c.setFont('Helvetica', 10); c.drawString(190, y, b)
        y -= 20
    footer(c, 'Kestrel Term Saver', 1); c.save()


# ---------- S8: one insurer's own wordings, for the "teach" test (two plans, same layout) ----------
PELICAN = {
    'A': [('Plan name', 'Pelican Term Assure'), ('Issuer', 'Pelican Life Insurance Ltd'), ('Admission age', '20 - 60 (age next birthday)'),
          ('Protection lasts', 'To age 75'), ('Plan denomination', 'SGD'), ('Smallest cover', 'S$100,000'),
          ('Payment rhythm', 'Yearly, half-yearly or monthly'), ('Cooling-off window', '14 days after you receive the policy'),
          ('Lapse protection', '30 days after the premium due date')],
    'B': [('Plan name', 'Pelican Term Flex'), ('Issuer', 'Pelican Life Insurance Ltd'), ('Admission age', '18 - 50 (age next birthday)'),
          ('Protection lasts', '10 or 20 years'), ('Plan denomination', 'SGD or USD'), ('Smallest cover', 'S$250,000'),
          ('Payment rhythm', 'Yearly or monthly'), ('Cooling-off window', '21 days after you receive the policy'),
          ('Lapse protection', '60 days after the premium due date')],
}
def s8(path, which):
    c = canvas.Canvas(path, pagesize=A4)
    c.setFont('Helvetica-Bold', 16); c.drawString(50, 790, 'Key Facts')
    y = 750
    for label, val in PELICAN[which]:
        c.setFont('Helvetica-Bold', 9); c.drawString(56, y, label)
        c.setFont('Helvetica', 9); c.drawString(230, y, val)
        y -= 20
    footer(c, PELICAN[which][0][1], 1); c.save()


# ---------- Rate sheets ----------
def rate(age, male, smoker):
    r = 0.45 + 0.018 * (age - 17) ** 1.55
    if not male: r *= 0.82
    if smoker: r *= 1.75
    return round(r, 2)

def r1(path):  # ages across the top, a row per gender and smoker status
    c = canvas.Canvas(path, pagesize=(842, 595))
    c.setFont('Helvetica-Bold', 14); c.drawString(40, 555, 'Harbourline LevelTerm Plus - Annual premium rates per S$1,000 sum assured (cover to age 65)')
    cats = [('Male Non-Smoker', True, False), ('Male Smoker', True, True), ('Female Non-Smoker', False, False), ('Female Smoker', False, True)]
    y = 520
    truth = []
    for start in range(18, 66, 12):
        ages = list(range(start, min(start + 12, 66)))
        c.setFont('Helvetica-Bold', 8); c.drawString(40, y, 'Age next birthday')
        for i, a in enumerate(ages): c.drawRightString(170 + i * 52, y, str(a))
        y -= 13
        for name, m, s in cats:
            c.setFont('Helvetica', 8); c.drawString(40, y, name)
            for i, a in enumerate(ages):
                v = rate(a, m, s); c.drawRightString(170 + i * 52, y, f'{v:.2f}')
            y -= 13
        y -= 14
    c.save()
    for a in range(18, 66):
        for name, m, s in cats: truth.append([a, 'Male' if m else 'Female', s, rate(a, m, s)])
    return truth

def r2(path):  # age bands
    c = canvas.Canvas(path, pagesize=A4)
    c.setFont('Helvetica-Bold', 13); c.drawString(50, 790, 'Tembusu TermGuard - Premium rates')
    c.setFont('Helvetica', 9); c.drawString(50, 774, 'Yearly premium per S$100,000 sum assured, cover to age 65. Age next birthday.')
    bands = [(19, 25), (26, 30), (31, 35), (36, 40), (41, 45), (46, 50), (51, 55), (56, 60)]
    heads = ['Age band', 'Male Non-Smoker', 'Male Smoker', 'Female Non-Smoker', 'Female Smoker']
    xs = [50, 150, 260, 360, 470]
    c.setFont('Helvetica-Bold', 9)
    for x, h in zip(xs, heads): c.drawString(x, 745, h)
    y = 728
    truth = []
    for lo, hi in bands:
        c.setFont('Helvetica', 9); c.drawString(xs[0], y, f'{lo} - {hi}')
        vals = [(True, False), (True, True), (False, False), (False, True)]
        for x, (m, s) in zip(xs[1:], vals):
            v = round(rate(hi, m, s) * 100, 0); c.drawString(x, y, f'{v:,.0f}')
            for a in range(lo, hi + 1): truth.append([a, 'Male' if m else 'Female', s, round(v / 100, 4)])
        y -= 16
    c.save()
    return truth

def r3(path):  # one table per gender and smoker status, title above, two age|premium pairs side by side
    c = canvas.Canvas(path, pagesize=A4)
    cats = [('MALE NON-SMOKER', True, False), ('MALE SMOKER', True, True), ('FEMALE NON-SMOKER', False, False), ('FEMALE SMOKER', False, True)]
    truth = []
    for name, m, s in cats:
        c.setFont('Helvetica-Bold', 13); c.drawString(50, 790, f'MC Protect Term  -  {name}')
        c.setFont('Helvetica', 9); c.drawString(50, 774, 'Annual premium per S$1,000 sum assured. Age last birthday.')
        c.setFont('Helvetica-Bold', 9)
        for x, h in [(60, 'Age'), (140, 'Premium'), (300, 'Age'), (380, 'Premium')]: c.drawString(x, 750, h)
        c.setFont('Helvetica', 9)
        for i, a in enumerate(range(17, 41)):
            y = 734 - i * 15
            c.drawString(60, y, str(a)); c.drawString(140, y, f'{rate(a, m, s):.2f}')
            b = a + 24
            c.drawString(300, y, str(b)); c.drawString(380, y, f'{rate(b, m, s):.2f}')
        for a in range(17, 65): truth.append([a, 'Male' if m else 'Female', s, rate(a, m, s)])
        c.showPage()
    c.save()
    return truth

def r4(path):  # Excel with abbreviated headings
    try:
        import openpyxl
    except ImportError:
        return None
    wb = openpyxl.Workbook(); ws = wb.active; ws.title = 'Rates'
    ws.append(['Bayfront Term 100 - annual premium rates per $1,000 sum assured'])
    ws.append([])
    ws.append(['ANB', 'M-NS', 'M-S', 'F-NS', 'F-S'])
    truth = []
    for a in range(18, 71):
        ws.append([a, rate(a, True, False), rate(a, True, True), rate(a, False, False), rate(a, False, True)])
        for m, s in [(True, False), (True, True), (False, False), (False, True)]: truth.append([a, 'Male' if m else 'Female', s, rate(a, m, s)])
    wb.save(path)
    return truth


# ---------- scans ----------
def scan(src, dst, deg=0.0, turn=0, noise=6, dpi=150, seed=1):
    rnd = random.Random(seed)
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(['pdftoppm', '-r', str(dpi), '-png', src, os.path.join(tmp, 'p')], check=True)
        imgs = []
        for f in sorted(os.listdir(tmp)):
            im = Image.open(os.path.join(tmp, f)).convert('L')
            if deg: im = im.rotate(deg, resample=Image.BICUBIC, expand=False, fillcolor=255)
            if turn: im = im.rotate(turn, expand=True)
            px = im.load()
            for _ in range(int(im.width * im.height * noise / 1000)):
                x, y = rnd.randrange(im.width), rnd.randrange(im.height); px[x, y] = rnd.choice([0, 90, 200])
            im = im.filter(ImageFilter.GaussianBlur(0.4))
            imgs.append(im.convert('RGB'))
        imgs[0].save(dst, save_all=True, append_images=imgs[1:], resolution=dpi)


p = lambda n: os.path.join(out, n)
s1(p('Tembusu_TermGuard_Product_Summary.pdf'))
s2(p('Harbourline_LevelTerm_Plus_Product_Summary.pdf'))
s3(p('Meridian_MC_Protect_Term_Product_Summary.pdf'))
s4(p('Bayfront_Term_100_Product_Summary.pdf'))
if os.path.exists(CJK): s5(p('Kallang_SecureTerm_Product_Summary.pdf'))
s6(p('Orchid_FlexiTerm_Product_Summary.pdf'))
s7(p('Kestrel_Term_Saver_Product_Summary.pdf'))
os.makedirs(os.path.join(out, 'teach'), exist_ok=True)
s8(os.path.join(out, 'teach', 'Pelican_Term_Assure_Product_Summary.pdf'), 'A')
s8(os.path.join(out, 'teach', 'Pelican_Term_Flex_Product_Summary.pdf'), 'B')
rates = {
    'Harbourline_LevelTerm_Plus_Rates.pdf': r1(p('Harbourline_LevelTerm_Plus_Rates.pdf')),
    'Tembusu_TermGuard_Rates.pdf': r2(p('Tembusu_TermGuard_Rates.pdf')),
    'Meridian_MC_Protect_Term_Rates.pdf': r3(p('Meridian_MC_Protect_Term_Rates.pdf')),
}
x = r4(p('Bayfront_Term_100_Rates.xlsx'))
if x: rates['Bayfront_Term_100_Rates.xlsx'] = x
scan(p('Tembusu_TermGuard_Product_Summary.pdf'), p('SCAN_tilted_Tembusu_TermGuard_Product_Summary.pdf'), deg=1.2)
scan(p('Harbourline_LevelTerm_Plus_Product_Summary.pdf'), p('SCAN_sideways_Harbourline_LevelTerm_Plus_Product_Summary.pdf'), turn=90, seed=2)
scan(p('Bayfront_Term_100_Product_Summary.pdf'), p('SCAN_upside_down_Bayfront_Term_100_Product_Summary.pdf'), turn=180, seed=3)
scan(p('Orchid_FlexiTerm_Product_Summary.pdf'), p('SCAN_Orchid_FlexiTerm_Product_Summary.pdf'), deg=-0.6, seed=4)
scan(p('Tembusu_TermGuard_Rates.pdf'), p('SCAN_tilted_Tembusu_TermGuard_Rates.pdf'), deg=0.8, seed=5)
rates['SCAN_tilted_Tembusu_TermGuard_Rates.pdf'] = rates['Tembusu_TermGuard_Rates.pdf']
with open(p('expected-rates.json'), 'w') as f: json.dump(rates, f)
print('made', len(os.listdir(out)), 'files in', out)
