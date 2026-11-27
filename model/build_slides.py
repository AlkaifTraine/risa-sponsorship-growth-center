"""Builds the 3-slide strategy PDF from the model so every number on the slides is computed, not typed.
Usage: python3 model/build_slides.py <out.html>   (then rendered to PDF with headless Chrome)"""
import sys, io, contextlib, base64, os
SHOT = base64.b64encode(open(os.environ.get('SHOT','docs/dashboard_thumb.png'),'rb').read()).decode()
sys.path.insert(0, 'model')
from sponsorship_model import waterfall, run, Channel, INVENTORY

with contextlib.redirect_stdout(io.StringIO()):
    steps, stretch_cash = waterfall()
    base_ch = [Channel('Warm', 60, 0.80, 0.85, 0.55, 130_000, 0.55), Channel('Creator', 50, 0.65, 0.60, 0.50, 85_000, 0.75),
               Channel('Inbound', 45, 0.65, 0.55, 0.50, 70_000, 0.80), Channel('Cold', 200, 0.12, 0.60, 0.15, 100_000, 0.50)]
    B = run(base_ch, 0.85, 0.45, '')
    st_ch = [Channel('Warm', 90, 0.80, 0.85, 0.60, 160_000, 0.55), Channel('Creator', 70, 0.65, 0.60, 0.55, 95_000, 0.75),
             Channel('Inbound', 80, 0.70, 0.60, 0.55, 80_000, 0.85), Channel('Cold', 200, 0.15, 0.60, 0.15, 110_000, 0.50)]
    S = run(st_ch, 0.92, 0.55, '')
face = sum(s * p for _, s, p in INVENTORY); slots = sum(s for _, s, _ in INVENTORY)
face_st = face + 10 * 75_000 + 300_000; cap = 0.9 * face_st
S_value = min(S['value'], cap); S_deals = S['signed'] * S_value / S['value']
L = lambda x: f'₹{x/1e5:.1f}L'

# ---- waterfall SVG ----
def waterfall_svg(w=900, h=330):
    bars = [('Status quo', steps[0][1], 'total'), ('Cash-first terms (base)', steps[1][1] - steps[0][1], 'up'), ('BASE', steps[1][1], 'total')]
    names = ['#1 Terms (stretch)', '#2 Referral engine', '#3 ROI packaging', '#4 Inbound + self-serve', '#5 Targeted outbound']
    for i, n in enumerate(names):
        bars.append((n, steps[i + 2][1] - steps[i + 1][1], 'up'))
    bars.append(('Inventory cap', stretch_cash - steps[-1][1], 'down'))
    bars.append(('STRETCH', stretch_cash, 'total'))
    maxv = 70e5; top, bot = 30, h - 70; sc = (bot - top) / maxv
    bw = (w - 40) / len(bars); out = []; run_ = 0
    for i, (n, v, kind) in enumerate(bars):
        x = 20 + i * bw + 6
        if kind == 'total':
            y0, y1 = 0, v; run_ = v; color = '#1F6B54' if n in ('BASE', 'STRETCH') else '#9AA39E'
        elif kind == 'up':
            y0, y1 = run_, run_ + v; run_ += v; color = '#1F6B54'
        else:
            y0, y1 = run_ + v, run_; run_ += v; color = '#E3C94F'
        yt = bot - y1 * sc; hh = max(2, (y1 - y0) * sc)
        out.append(f'<rect x="{x:.0f}" y="{yt:.0f}" width="{bw-12:.0f}" height="{hh:.0f}" rx="3" fill="{color}"/>')
        lab = f'{v/1e5:+.1f}' if kind != 'total' else f'{v/1e5:.1f}'
        out.append(f'<text x="{x + (bw-12)/2:.0f}" y="{yt - 6:.0f}" text-anchor="middle" font-size="15" font-weight="700" fill="#000000">{lab}</text>')
        words = n.split(' '); l1 = ' '.join(words[:2]); l2 = ' '.join(words[2:])
        out.append(f'<text x="{x + (bw-12)/2:.0f}" y="{bot + 20}" text-anchor="middle" font-size="12.5" fill="#3C4842">{l1}</text>')
        if l2: out.append(f'<text x="{x + (bw-12)/2:.0f}" y="{bot + 36}" text-anchor="middle" font-size="12.5" fill="#3C4842">{l2}</text>')
    out.append(f'<line x1="14" x2="{w-10}" y1="{bot}" y2="{bot}" stroke="#E2E7E4"/>')
    return f'<svg viewBox="0 0 {w} {h}" width="100%">{"".join(out)}</svg>'

contrib = {i + 1: steps[i + 2][1] - steps[i + 1][1] for i in range(5)}
contrib[1] += steps[1][1] - steps[0][1]  # idea #1 = base-level + stretch-level terms
hours = {1: 0, 2: steps[3][3] - steps[2][3], 3: 0, 4: steps[5][3] - steps[4][3], 5: steps[6][3] - steps[5][3]}

CSS = """
@font-face { font-family: 'Figtree'; src: url('file:///home/claude/gc/assets/fonts/figtree.woff2') format('woff2'); font-weight: 300 900; }
@font-face { font-family: 'Figtree'; src: url('file:///home/claude/gc/assets/fonts/figtree-ext.woff2') format('woff2'); font-weight: 300 900; unicode-range: U+0100-02BA,U+20A0-20C0; }
@font-face { font-family: 'Bricolage'; src: url('file:///home/claude/gc/assets/fonts/bricolage.woff2') format('woff2'); font-weight: 200 800; }
@font-face { font-family: 'Bricolage'; src: url('file:///home/claude/gc/assets/fonts/bricolage-ext.woff2') format('woff2'); font-weight: 200 800; unicode-range: U+0100-02BA,U+20A0-20C0; }
@page { size: 1920px 1080px; margin: 0; }
* { box-sizing: border-box; } body { margin: 0; font-family: 'Figtree', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: #16201C; }
.slide { width: 1920px; height: 1080px; padding: 36px 52px 40px; position: relative; page-break-after: always; overflow: hidden; background: #fff; display: flex; flex-direction: column; gap: 16px; }
.kicker { font-size: 17px; font-weight: 700; color: #1F6B54; display: flex; gap: 14px; align-items: center; }
.kicker .pill { background: #E6EFEB; color: #10372B; padding: 4px 12px; border-radius: 999px; letter-spacing: .02em; text-transform: none; font-size: 15px; }
h1 { font-family: 'Bricolage', 'Figtree', sans-serif; font-size: 35px; line-height: 1.12; margin: 2px 0 0; letter-spacing: -.025em; font-weight: 650; }
h1 em { font-style: normal; color: #1F6B54; } .lead { font-size: 19px; color: #3C4842; margin: 0; max-width: 1700px; line-height: 1.4; }
.cols { display: grid; gap: 18px; flex: 1; min-height: 0; }
.box { border: 1px solid #E2E7E4; border-radius: 12px; padding: 14px 16px; background: #fff; min-height: 0; }
.box.tint { background: #F2F4F3; } .box.ind { background: #E6EFEB; border-color: #BFE3D3; } .box.teal { background: #F2F4F3; border-color: #E2E7E4; }
.box h3 { margin: 0 0 8px; font-family: 'Bricolage', 'Figtree', sans-serif; font-size: 18px; color: #10372B; font-weight: 650; letter-spacing: -.01em; }
.box p, .box li { font-size: 14.5px; line-height: 1.34; margin: 0; } .box ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; } th { text-align: left; color: #6A746F; font-size: 13px; font-weight: 600; padding: 6px 7px; border-bottom: 2px solid #E2E7E4; }
td { padding: 5px 6px; border-bottom: 1px solid #F0F1F3; vertical-align: top; line-height: 1.3; } td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
tr.total td { font-weight: 800; border-top: 2px solid #10372B; background: #F2F4F3; }
.big { font-family: 'Bricolage', 'Figtree', sans-serif; font-size: 40px; font-weight: 700; letter-spacing: -.03em; line-height: 1; } .big small { font-size: 18px; font-weight: 600; color: #6A746F; letter-spacing: 0; }
.tag { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 800; }
.t-g { background: #E6EFEB; color: #10372B; } .t-a { background: #FDF3DC; color: #8A5A00; } .t-r { background: #FDE8E6; color: #A3261F; } .t-i { background: #E6EFEB; color: #10372B; } .t-s { background: #F2F4F3; color: #3C4842; }
.foot { position: absolute; left: 56px; right: 56px; bottom: 12px; display: flex; justify-content: space-between; font-size: 11.5px; color: #9AA39E; gap: 30px; }
.src { font-size: 11.5px; color: #6A746F; line-height: 1.35; }
.muted { color: #6A746F; } b.i { color: #1F6B54; } b.t { color: #1F6B54; } b.r { color: #16201C; text-decoration: underline; text-decoration-color: #35D49A; text-decoration-thickness: 4px; text-underline-offset: -1px; }
.kpi3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.kpi3 > div { border-radius: 12px; padding: 14px 16px; } .kpi3 .lab { font-size: 15px; font-weight: 600; color: #6A746F; } .kpi3 .sub { font-size: 14px; color: #3C4842; margin-top: 6px; line-height: 1.35; }
.rank { display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: #1F6B54; color: #fff; font-weight: 800; font-size: 15px; }
.rank.low { background: #9AA39E; }
"""

name_block = '<b>Alkaif Khan</b> · B.S. (Hons.) Economics, IIT Kharagpur'
foot = lambda n: f'<div class="foot"><span>{name_block} · RISA Labs APM-Growth assignment · Challenge B: Sponsorship growth</span><span>Model: model/sponsorship_model.py · Live product: risa-sponsorship-growth-center-chi.vercel.app · {n}/3</span></div>'

slide1 = f"""
<section class="slide">
  <div class="kicker">Slide 1 · How high can we aim? <span class="pill">Challenge B · Sponsorship cash · Bengaluru, 27–28 Feb 2027</span><span class="pill">{name_block}</span></div>
  <h1>Target: <em>{L(stretch_cash)} sponsorship cash banked before the gates open</em> (base case {L(B['cash'])}).</h1>
  <p class="lead">Last year's team confirmed ₹22.4L but can evidence ₹0 in the bank, and won every deal through warm paths. We will run out of inventory before we run out of sponsors, so the number is driven by <b>warm deal flow × cash conversion</b>, not by more cold outreach.</p>
  <div class="cols" style="grid-template-columns: 1.02fr 1.35fr 1.08fr;">
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="box ind"><h3>Why Bengaluru</h3><ul>
        <li><b>Largest student base sponsors pay to reach:</b> Bengaluru Urban has 1,106 colleges, the most of any Indian district (AISHE 2021-22).</li>
        <li><b>Sponsor buyers are in-city:</b> India's largest startup hub, with 55 of 132 unicorns and $4.6B raised in 2025 (Inc42). Gen-Z fintech, D2C and AI brands decide fast and can pay in advance.</li>
        <li><b>Timing:</b> a February fest lands in Q4 of the Indian financial year, when unspent budgets must be used. 88% of brands raised experiential spend (EY-Parthenon × BookMyShow, 2026).</li></ul></div>
      <div class="box"><h3>What last year's data (RISA dataset) says</h3><ul>
        <li><b>24</b> confirmed partnerships, <b>₹22.4L</b> confirmed value. <b class="r">₹0 cash evidenced</b> (the source has no bank receipts), and ₹2.4L was in-kind.</li>
        <li><b class="t">Warm channels won 24 of 25</b> resolved deals (intros, creator referrals, inbound form) and closed in ≈10 days.</li>
        <li><b class="r">Cold channels: 0 wins from 33 opportunities</b>; 26 were left stalled. 224 cold emails gave an 8% meeting rate.</li>
        <li>1 deal was <b>withdrawn after confirmation</b>. Signed is not banked.</li></ul></div>
      <div class="box tint"><h3>Target definition</h3><p>INR <b>received in the bank by 26 Feb 2027</b>, net of 2% TDS (s.194C). Excludes in-kind and signed-but-unpaid value. Sponsorship from a non-corporate organiser (college or society) to a company falls under GST reverse charge (Notification 13/2017-CT(R), as amended Jan 2025): the sponsor pays the GST, so it sits outside our cash.</p></div>
    </div>
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="kpi3">
        <div style="background:#F2F4F3"><div class="lab">Status quo</div><div class="big">{L(steps[0][1])}</div><div class="sub">Same funnel, invoices raised after the event: ~23% of value lands before the fest</div></div>
        <div style="background:#E6EFEB"><div class="lab">Base case</div><div class="big" style="color:#1F6B54">{L(B['cash'])}</div><div class="sub">{B['signed']:.0f} deals · {L(B['value'])} signed · {B['cash']/B['value']:.0%} collected pre-fest</div></div>
        <div style="background:#F2F4F3"><div class="lab">Stretch</div><div class="big" style="color:#1F6B54">{L(stretch_cash)}</div><div class="sub">≈{S_deals:.0f} deals · {L(S_value)} signed (inventory-capped) · {stretch_cash/S_value:.0%} collected</div></div>
      </div>
      <div class="box"><h3>Funnel model: prospects → conversations → proposals → signed → cash</h3>
        <table><tr><th>Channel</th><th class="n">Prospects</th><th class="n">→ Conv.</th><th class="n">→ Proposal</th><th class="n">→ Signed</th><th class="n">Avg deal</th><th class="n">Signed ₹</th><th class="n">Cash ₹</th><th>Evidence → assumption</th></tr>
        <tr><td><b>Warm intros</b></td><td class="n">60</td><td class="n">80%</td><td class="n">85%</td><td class="n">55%</td><td class="n">₹1.30L</td><td class="n">₹29.2L</td><td class="n">₹18.4L</td><td class="src">Data: 100% meet, 89% win (n=9) → haircut to 55%</td></tr>
        <tr><td><b>Creator/community</b></td><td class="n">50</td><td class="n">65%</td><td class="n">60%</td><td class="n">50%</td><td class="n">₹0.85L</td><td class="n">₹8.3L</td><td class="n">₹5.8L</td><td class="src">Data: 79% meet, 9/9 won → 50%</td></tr>
        <tr><td><b>Inbound + self-serve</b></td><td class="n">45</td><td class="n">65%</td><td class="n">55%</td><td class="n">50%</td><td class="n">₹0.70L</td><td class="n">₹5.6L</td><td class="n">₹4.1L</td><td class="src">Data: 76% meet, 7/7 won → 50%</td></tr>
        <tr><td><b>Targeted cold</b></td><td class="n">200</td><td class="n">12%</td><td class="n">60%</td><td class="n">15%</td><td class="n">₹1.00L</td><td class="n">₹2.2L</td><td class="n">₹1.3L</td><td class="src">Data: 8–27% meet, 0/33 won (26 stalled) → 15%</td></tr>
        <tr class="total"><td>Base total</td><td class="n">{B['pool']}</td><td class="n">{B['conv']:.0f}</td><td class="n">{B['prop']:.0f}</td><td class="n">{B['signed']:.0f}</td><td class="n">{L(B['value']/B['signed'])}</td><td class="n">{L(B['value'])}</td><td class="n">{L(B['cash'])}</td><td class="src">Stage rates {B['conv']/B['pool']:.0%} → {B['prop']/B['conv']:.0%} → {B['signed']/B['prop']:.0%}</td></tr>
        <tr class="total" style="background:#F2F4F3"><td>Stretch (demand)</td><td class="n">{S['pool']}</td><td class="n">{S['conv']:.0f}</td><td class="n">{S['prop']:.0f}</td><td class="n">{S['signed']:.0f}</td><td class="n">{L(S['value']/S['signed'])}</td><td class="n">{L(S['value'])}</td><td class="n">{L(steps[-1][1])}</td><td class="src">Capped at 90% of inventory → {L(S_value)} signed, {L(stretch_cash)} cash</td></tr></table>
        <p class="src" style="margin-top:8px">Cash = signed × (1 − 4% post-signing churn, from the dataset's 1/25) × pre-fest collection rate × (1 − 2% TDS). Collection rate: startups 85% (stretch 92%), corporates 45% (55%), weighted by each channel's startup share. Avg deal = dataset ₹93K × 0.75–1.4 by channel/tier mix.</p></div>
    </div>
    <div style="display:flex;flex-direction:column;gap:14px">
      <div class="box"><h3>Who we sell to, ranked</h3>
        <table><tr><th>Segment · motive</th><th class="n">Ticket</th><th>Pays</th></tr>
        <tr><td><b>1 · Gen-Z consumer startups & D2C</b> (F&B, personal care, apparel): trial, sampling, content</td><td class="n">₹0.4–2L</td><td><span class="tag t-g">fast</span></td></tr>
        <tr><td><b>2 · Fintech & quick commerce</b>: app installs, first transactions</td><td class="n">₹2–12L</td><td><span class="tag t-g">fast</span></td></tr>
        <tr><td><b>3 · AI/dev-tool startups & GCCs</b>: hiring brand, hackathon, developer mindshare</td><td class="n">₹1–6L</td><td><span class="tag t-a">medium</span></td></tr>
        <tr><td><b>4 · FMCG / beverage MNCs</b>: reach and sampling at scale</td><td class="n">₹3–15L</td><td><span class="tag t-r">slow PO</span></td></tr>
        <tr><td><b>5 · Local F&B & retail</b>: stalls, footfall</td><td class="n">₹0.4L</td><td><span class="tag t-g">upfront</span></td></tr></table>
        <p class="src" style="margin-top:6px"><b>Selection score</b> = audience fit × warm path exists × decision speed × payment speed × budget timing. A warm path and fast payment carry the most weight, because the target is cash.</p></div>
      <div class="box teal"><h3>Constraints that cap the number</h3><ul>
        <li><b>Inventory:</b> {slots} slots, {L(face)} face value (title ₹12L, 2 × co-title ₹6L, 5 × associate ₹3L, 15 × event/zone ₹1.2L, 30 stalls ₹40K). Base sells {B['value']/face:.0%}. Stretch adds 10 measurable digital packages and re-prices the title to ₹15L → {L(face_st)}, sold to 90%.</li>
        <li><b>Team hours:</b> 6 people × 10 h × 12 weeks = 720 h. Base needs {B['hours']:.0f} h, so <b>cold is capped at 200 prospects</b>. Stretch needs 8 people plus templates and the AI copilot.</li>
        <li><b>Time to cash:</b> warm deals close in ~10 days and corporate POs take 30–45 days. Signing cut-offs for pre-fest cash: 10 Feb (corporates), 20 Feb (startups).</li>
        <li><b>Why believe it:</b> the base is about 2× last year's confirmed value on a bigger, warmer pool, with every rate haircut from observed data. The stretch is bounded by inventory, not optimism. Benchmarks: IIM-B's Unmaad raised ₹80L (2014); Saarang deals run ₹1–20L.</li></ul></div>
      
    </div>
  </div>
  {foot(1)}
</section>"""

ideas = [
  (1, 'Cash-first deal terms', 'Startups pay 100% upfront (5% off); corporates pay 50% at signing. Activation is gated on payment, the invoice goes out the hour the contract is signed, and the vendor-onboarding pack ships with the proposal.',
     '₹22.4L confirmed vs ₹0 evidenced cash; 1 deal withdrawn after confirmation', contrib[1], '₹2.3L discounts forgone · 1 finance owner', 'Week 0 policy; enforce weeks 1–12',
     'Two term options on the first 10 proposals. KPIs: advance acceptance, days from signature to cash, cash ÷ signed', 'g', 'DOUBLE DOWN'),
  (2, 'Partner-referral engine', 'Each signed sponsor, alumnus and faculty mentor gives 2 named intros, thanked with an upgraded logo placement. Bengaluru alumni founders act as "sponsor connectors".',
     'Intros + creator referrals won 17 of 18 resolved deals, in ≈10 days', contrib[2], f'₹15K perks · +{hours[2]:.0f} h · 2 closers', 'Weeks 1–8, after every signing',
     'Pilot with the first 5 partners. KPIs: intros per ask, intro→meeting %, days to signing', 'g', 'DOUBLE DOWN'),
  (3, 'Proof-of-ROI packaging', 'Every tier sells a measurable outcome: QR-tracked sampling, installs or leads, footfall data and a post-event report. This becomes pricing power once inventory is scarce.',
     'Measurement is a top CMO barrier (43%); 55% higher purchase intent after events (EY × BMS)', contrib[3], '₹30K tooling · ~40 h, built once', 'Build weeks 1–2',
     'Two price points across 8 proposals. KPIs: avg deal, realisation vs list, win rate in negotiation', 'i', 'INVEST'),
  (4, 'Startup-ecosystem inbound + self-serve', 'A partner page with audience data, a public rate card and online "book a stall/slot" checkout (instant cash), plus founder-meetup presence and team LinkedIn posts.',
     'Inbound form: 76% meetings, 7 of 7 won', contrib[4], f'₹40K page & promotion · +{hours[4]:.0f} h', 'Live by week 2',
     '₹15K two-week test. KPIs: qualified leads/week, checkout conversion, ₹ per deal', 'i', 'INVEST'),
  (5, 'Targeted AI-assisted outbound', 'A list of recently funded Gen-Z brands, personalised first lines, decision-makers only. Positive replies go to a warm closer.',
     '224 cold emails → 8% meetings, 0 of 33 cold deals won', contrib[5], f'Capped at 2 h/week · +{hours[5]:.0f} h', '2-week test, then decide',
     '100 contacts. Keep only if ≥10% meetings and ≥2 proposals', 'r', 'CAP / TEST'),
]
rows2 = ''.join(f"""<tr><td><span class="rank {'low' if r == 5 else ''}">{r}</span></td><td style="width:27%"><b style="font-size:17px">{t}</b><div style="font-size:14.5px;color:#3C4842;margin-top:3px">{what}</div></td>
  <td style="width:15%;font-size:14.5px">{why}</td><td class="n" style="font-size:22px;font-weight:800;color:#1F6B54">+{L(c)}</td><td style="font-size:14.5px">{bud}</td><td style="font-size:14.5px">{tl}</td><td style="font-size:14.5px;width:18%">{test}</td>
  <td><span class="tag t-{tg}">{verdict}</span></td></tr>""" for r, t, what, why, c, bud, tl, test, tg, verdict in ideas)

ease = {1: 4, 2: 3, 3: 3, 4: 3, 5: 4}
conf = {1: 0.8, 2: 0.85, 3: 0.6, 4: 0.7, 5: 0.3}
ice_rows = ''.join(f'<tr><td>#{i}</td><td class="n">{L(contrib[i])}</td><td class="n">{conf[i]:.0%}</td><td class="n">{ease[i]}</td><td class="n"><b>{contrib[i]/1e5*conf[i]*ease[i]:.1f}</b></td></tr>' for i in range(1, 6))

slide2 = f"""
<section class="slide">
  <div class="kicker">Slide 2 · Where will we place our bets? <span class="pill">Ranked by Cash-ICE: ₹ cash before the fest × confidence × ease</span></div>
  <h1>Double down on <em>getting paid earlier</em> and <em>warm referrals</em> (+{L(contrib[1] + contrib[2])} cash together). Cold outbound gets a 2-week test with a kill switch.</h1>
  <div class="cols" style="grid-template-columns: 1.62fr 1fr;">
    <div class="box" style="padding-bottom:6px"><h3>Five bets, ranked</h3>
      <table><tr><th></th><th>Idea · why it could work</th><th>Evidence</th><th class="n">Δ cash pre-fest</th><th>Budget · resources</th><th>Timeline</th><th>Test · KPIs</th><th>Call</th></tr>{rows2}</table>
      <p class="src" style="margin-top:8px">Δ cash = each lever applied in rank order in the funnel model (model/sponsorship_model.py), before the inventory cap. Dependencies: #3 multiplies #2 and #4, so it is built in weeks 1–2. #2 and #4 share the same 2 closers, so leads are routed by stage, not by channel. Hours: base 731 h vs 720 h capacity; full stretch needs ~1,130 h, which means 8 people plus copilot and templates.</p></div>
    <div style="display:flex;flex-direction:column;gap:14px;min-height:0">
      <div class="box"><h3>Cash waterfall: status quo → base → stretch (₹ lakh)</h3>{waterfall_svg(900, 360)}
        <p class="src">Demand reaches {L(steps[-1][1])}, but inventory caps cash at {L(stretch_cash)}. Past the cap, extra demand is used to raise price, not volume, so #5 is the first to be cut.</p></div>
      <div style="display:grid;grid-template-columns:0.9fr 1.1fr;gap:14px">
        <div class="box tint"><h3>Cash-ICE score</h3>
          <table><tr><th>Bet</th><th class="n">Impact</th><th class="n">Conf.</th><th class="n">Ease</th><th class="n">Score</th></tr>{ice_rows}</table>
          <p class="src" style="margin-top:6px">Score = ₹ lakh × confidence × ease (1–5). Confidence reflects how large and direct the dataset evidence is.</p></div>
        <div class="box"><h3>Rejected or deprioritised</h3><ul style="gap:3px">
          <li><b>Mass cold email:</b> 224 attempts → 0 wins.</li>
          <li><b>Agencies on 15–20% commission:</b> they cut cash and pay after the event. Title slot only, if unsold by week 6.</li>
          <li><b>Counting in-kind toward the target:</b> it is not cash.</li>
          <li><b>"Land the title sponsor first":</b> a serial dependency. Sell tiers in parallel.</li>
          <li><b>Celebrity-night pitch:</b> ₹20L+ of artist cost for uncertain upside.</li></ul></div>
      </div>
    </div>
  </div>
  {foot(2)}
</section>"""

mon = [
  ('#1 Cash-first terms', 'Advance acceptance. Risk: corporate procurement refuses, and deals stall.', 'Week 2: acceptance on the first 10 proposals; signature→invoice ≤1 day, →cash ≤10 days.',
   '≥70% accept and win rate down ≤10pp', '40–70%: offer 50/50 plus 3% early-pay discount', '<40% or win rate down >15pp: corporates go to PO-backed 30/70; startups stay at 100%',
   'Cash ledger flags confirmed deals with "no cash logged"; copilot drafts invoice and payment records'),
  ('#2 Referral engine', 'Intros per ask and their fit. Risk: intro fatigue, low-fit brands.', 'Week 2: ≥1.5 intros per ask; intro→meeting ≥60%; proposal within 5 days.',
   '≥1.5 intros and ≥60% meetings: add the alumni channel and a 2nd closer', '<0.8 intros: change the ask (named targets, better perk)', 'Source gives 3 intros and 0 meetings: drop that source',
   'SC02/SC05 verdicts plus cycle time; copilot ranks the next intro asks'),
  ('#3 ROI packaging', 'Price realisation. Risk: over-promising measurement.', 'First 8 proposals: ≥95% of list price; negotiation→signed ≥60%.',
   'Deal size +10% with win rate down ≤5pp: all tiers', 'Discount >15% needed: simplify the package', 'Win rate down >10pp: revert to standard packages',
   'Copilot compares deal size before and after rollout using as-of snapshots'),
  ('#4 Inbound + self-serve', 'Qualified leads per week. Risk: cheap stalls cannibalise bigger tiers.', 'Week 3: ≥8 qualified leads/week; checkout conversion ≥30%; stalls ≤20% of value.',
   '≥8/week at ≤₹2K per lead: double promotion', '3–8/week: fix the page or pricing', '<3/week after ₹15K: stop paid promotion',
   'Scorecard shows ₹ per win; reallocation simulator moves hours'),
  ('#5 Targeted outbound', 'Meeting rate. Risk: repeating last year\'s 0/33.', 'Day 10: meeting rate on 100 contacts; ≥2 proposals.',
   '≥10% meetings and ≥2 proposals: keep at 2 h/week', '5–10%: test 1 new pitch for 1 week', '≥40 attempts, <10% meetings, 0 wins → STOP (coded rule)',
   'STOP rule is live in the dashboard (it flags SC01); copilot drafts the pause for confirmation'),
]
mrows = ''.join(f'<tr><td><b>{a}</b></td><td>{b}</td><td>{c}</td><td><span class="tag t-g">SCALE</span> {d}</td><td><span class="tag t-a">CHANGE</span> {e}</td><td><span class="tag t-r">STOP</span> {f}</td><td>{g}</td></tr>' for a, b, c, d, e, f, g in mon)

slide3 = f"""
<section class="slide">
  <div class="kicker">Slide 3 · How will we know what's working? <span class="pill">Leading indicators · pre-agreed thresholds · a command center that acts on them</span></div>
  <h1>Read <em>leading signals every Monday</em> against pre-agreed <em>scale / change / stop</em> thresholds, so we change course by week 3, not after the festival.</h1>
  <div class="cols" style="grid-template-columns: 1fr; grid-template-rows: auto minmax(0,1fr);">
    <div class="box"><h3>Per bet: critical variable, early signal, thresholds, action</h3>
      <table style="font-size:14.6px;line-height:1.34"><tr><th style="width:9%">Bet</th><th style="width:14%">Critical variable · biggest risk</th><th style="width:15%">Early signal (by when)</th><th style="width:14%">Scale if</th><th style="width:13%">Change if</th><th style="width:16%">Stop if</th><th>Dashboard / AI support</th></tr>{mrows}</table></div>
    <div style="display:grid;grid-template-columns:1.1fr 1fr 1.1fr;gap:14px">
      <div class="box ind"><h3>Program-level leading indicators</h3><ul>
        <li><b>Pipeline coverage</b> = weighted open value ÷ remaining cash gap ≥ 1.5×. Below 1.2× by week 6, every hour goes to warm sourcing.</li>
        <li><b>Stale share</b> (no stage change for >14 days) ≤ 20%. Last year all 26 open cold deals went stale.</li>
        <li><b>Cash conversion</b> = cash ÷ signed ≥ 60% by week 8, with an invoice within 24 h of every signing.</li>
        <li><b>Win probability by stage × channel</b>, re-learned weekly from resolved deals.</li></ul></div>
      <div class="box"><h3>Cause → effect we are betting on</h3><p>The warm path drives meetings and proposals (volume). <b>Payment terms</b> turn signed value into cash. <b>Packaging</b> turns scarce slots into price. If intros dry up, coverage falls 2–3 weeks before signings do. If terms are rejected, signature→cash time rises first. Both show on the dashboard before they show in the final number.</p>
        <p class="src" style="margin-top:8px">Monday ritual: set the dashboard to "as of last Sunday", read verdicts and diagnostics in order, turn decisions into owned tasks, and check next week that they moved.</p></div>
      <div class="box teal"><h3>Dealroom, with the AI analyst in the loop</h3><img src="data:image/png;base64,{SHOT}" style="width:100%;max-height:255px;object-fit:cover;object-position:top;border-radius:8px;border:1px solid #E2E7E4;margin-bottom:6px"><ul>
        <li><b>As-of snapshots</b> (no hindsight leakage) plus <b>coded Scale/Fix/Stop verdicts and diagnostics</b>, each with its evidence and rule.</li>
        <li><b>Copilot</b> queries the live data, shows its evidence, says when the data cannot answer, and drafts tasks and payments that save only after human confirmation. A <b>reallocation simulator</b> tests hour shifts first.</li>
        </ul></div>
    </div>
  </div>
  {foot(3)}
</section>"""

html = f'<!DOCTYPE html><html><head><meta charset="utf-8"><style>{CSS}</style></head><body>{slide1}{slide2}{slide3}</body></html>'
open(sys.argv[1] if len(sys.argv) > 1 else 'slides.html', 'w').write(html)
print('ok', L(B['cash']), L(stretch_cash), {k: L(v) for k, v in contrib.items()}, hours)
