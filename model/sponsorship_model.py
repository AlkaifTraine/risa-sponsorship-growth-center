"""Sponsorship cash model: Bengaluru college festival, 27-28 Feb 2027.
Objective: maximise sponsorship CASH IN BANK before the festival opens (cut-off 26 Feb 2027).
Every rate is anchored to the RISA CampusFest 2025 dataset (computed by the Growth Center) and then haircut.
Run:  python3 model/sponsorship_model.py   -> prints all tables used in the slides and README.
"""
from dataclasses import dataclass

# ---------- Evidence from the dataset (CampusFest 2025, computed in the Growth Center, as of 20 Apr 2025) ----------
DATASET = {
    #                 brands reached, meeting brands, opportunities, won, resolved
    'Warm intros (SC02)':        dict(reached=8,  met=8,  opps=9,  won=8, resolved=9),
    'Creator referrals (SC05)':  dict(reached=19, met=15, opps=9,  won=9, resolved=9),
    'Inbound form (SC04)':       dict(reached=17, met=13, opps=7,  won=7, resolved=7),
    'Cold email (SC01)':         dict(reached=91, met=7,  opps=11, won=0, resolved=2),
    'LinkedIn (SC03)':           dict(reached=37, met=10, opps=12, won=0, resolved=3),
    'Revival (SC06)':            dict(reached=20, met=7,  opps=10, won=0, resolved=2),
}
DATASET_AVG_DEAL = 93_333      # 24 confirmed, Rs 22.40 L
DATASET_CHURN = 1 / 25         # 1 of 25 ever-confirmed deals withdrawn after confirmation (O006)
TDS = 0.02                     # s.194C: sponsorship = advertising contract, 2% deducted at source by companies

# ---------- Supply: sponsorship inventory (caps the upside) ----------
INVENTORY = [  # tier, slots, list price
    ('Title partner', 1, 1_200_000),
    ('Co-title / powered-by', 2, 600_000),
    ('Associate (stage & night partners)', 5, 300_000),
    ('Event & zone partners', 15, 120_000),
    ('Stalls & sampling', 30, 40_000),
]

@dataclass
class Channel:
    name: str
    pool: int          # prospect brands we can put into this channel in 12 weeks
    conv: float        # prospect -> conversation (meeting held)
    prop: float        # conversation -> proposal sent
    win: float         # proposal -> signed
    avg_deal: int      # average signed value (INR)
    startup_share: float  # share of value from startups/D2C (fast payers) vs corporates
    hrs_per_prospect: float = 0.25

def run(channels, advance_startup, advance_corporate, label):
    rows, tot = [], dict(pool=0, conv=0, prop=0, signed=0, value=0, cash=0, hours=0)
    for c in channels:
        conv = c.pool * c.conv; prop = conv * c.prop; signed = prop * c.win; value = signed * c.avg_deal
        collect = c.startup_share * advance_startup + (1 - c.startup_share) * advance_corporate
        cash = value * (1 - DATASET_CHURN) * collect * (1 - TDS)
        hours = c.pool * c.hrs_per_prospect + conv * 1.5 + prop * 3 + signed * 4
        rows.append((c.name, c.pool, conv, prop, signed, c.avg_deal, value, collect, cash, hours))
        for k, v in zip(['pool', 'conv', 'prop', 'signed', 'value', 'cash', 'hours'], [c.pool, conv, prop, signed, value, cash, hours]): tot[k] += v
    print(f'\n=== {label} ===')
    print(f"{'channel':34}{'pool':>6}{'conv':>7}{'prop':>7}{'signed':>8}{'avgdeal':>10}{'signed Rs':>12}{'collect%':>9}{'cash Rs':>12}{'hrs':>7}")
    for r in rows:
        print(f'{r[0]:34}{r[1]:>6}{r[2]:>7.1f}{r[3]:>7.1f}{r[4]:>8.1f}{r[5]:>10,}{r[6]:>12,.0f}{r[7]:>9.0%}{r[8]:>12,.0f}{r[9]:>7.0f}')
    print(f"{'TOTAL':34}{tot['pool']:>6}{tot['conv']:>7.1f}{tot['prop']:>7.1f}{tot['signed']:>8.1f}{'':>10}{tot['value']:>12,.0f}{tot['cash']/max(tot['value'],1):>9.0%}{tot['cash']:>12,.0f}{tot['hours']:>7.0f}")
    print(f"conversion: prospect->conv {tot['conv']/tot['pool']:.1%}, conv->proposal {tot['prop']/tot['conv']:.1%}, proposal->signed {tot['signed']/tot['prop']:.1%}, avg deal {tot['value']/tot['signed']:,.0f}")
    return tot

if __name__ == '__main__':
    print('Dataset evidence:')
    for k, d in DATASET.items():
        print(f"  {k:26} meet/reached {d['met']/d['reached']:.0%}  opps/reached {d['opps']/d['reached']:.0%}  won/opps {d['won']/d['opps']:.0%}  (resolved {d['resolved']})")
    face = sum(s * p for _, s, p in INVENTORY); slots = sum(s for _, s, _ in INVENTORY)
    print(f'Inventory: {slots} slots, face value Rs {face:,}')

    # BASE: dataset rates with haircuts (warm 89-100% -> 50-55% because samples are 7-9 deals; cold 0/33 -> 15% because 26 of 33
    # cold deals were left open/stalled rather than lost). Deal sizes = dataset avg Rs 93k x ~1.1-1.4 tier-1 / tier-mix premium.
    base = [
        Channel('Warm intros (alumni, past sponsors, faculty)', 60, 0.80, 0.85, 0.55, 130_000, 0.55),
        Channel('Creator & community referrals', 50, 0.65, 0.60, 0.50, 85_000, 0.75),
        Channel('Inbound (partner page, events, self-serve)', 45, 0.65, 0.55, 0.50, 70_000, 0.80),
        Channel('Targeted cold outbound (ICP list)', 200, 0.12, 0.60, 0.15, 100_000, 0.50),
    ]
    status_quo = run(base, 0.30, 0.15, 'BASE funnel with STATUS-QUO terms (invoice after event: ~30% startups / 15% corporates pay before fest)')
    b = run(base, 0.85, 0.45, 'BASE (cash-first terms: 100% advance for startups, 50% advance at signing for corporates)')

    stretch = [
        Channel('Warm intros (alumni, past sponsors, faculty)', 90, 0.80, 0.85, 0.60, 160_000, 0.55),
        Channel('Creator & community referrals', 70, 0.65, 0.60, 0.55, 95_000, 0.75),
        Channel('Inbound (partner page, events, self-serve)', 80, 0.70, 0.60, 0.55, 80_000, 0.85),
        Channel('Targeted cold outbound (ICP list)', 200, 0.15, 0.60, 0.15, 110_000, 0.50),
    ]
    s = run(stretch, 0.92, 0.55, 'STRETCH DEMAND (referral engine widens warm pool; ROI packaging lifts deal size; self-serve checkout)')
    # Stretch is supply-bound: cap signed value at 90% sell-through of an expanded inventory
    extra_inventory = 10 * 75_000 + (1_500_000 - 1_200_000)   # 10 measurable digital/creator packages + title re-priced to Rs 15 L
    face_stretch = face + extra_inventory
    cap = 0.90 * face_stretch
    s_value = min(s['value'], cap)
    s_collect = s['cash'] / s['value']
    s_cash = s_value * s_collect
    print(f"\nStretch supply cap: face Rs {face_stretch/1e5:.1f} L (base inventory Rs {face/1e5:.1f} L + Rs {extra_inventory/1e5:.1f} L new), 90% sell-through = Rs {cap/1e5:.1f} L")
    print(f"Stretch demand Rs {s['value']/1e5:.1f} L > cap -> realised signed Rs {s_value/1e5:.1f} L; cash before fest Rs {s_cash/1e5:.1f} L ({s_collect:.0%} collected)")
    print(f"\nInventory check: base {b['signed']:.0f} deals / {slots} slots, Rs {b['value']/1e5:.1f} L of Rs {face/1e5:.1f} L face ({b['value']/face:.0%} sell-through by value)")
    print(f"Capacity: team 6 x 10 h/wk x 12 wk = 720 h. Base needs {b['hours']:.0f} h. Stretch demand needs {s['hours']:.0f} h -> requires 8 people x 10 h (960 h) + 25% time saved by templates/AI copilot")
    print(f"Payment-terms lever alone (base funnel): Rs {(b['cash']-status_quo['cash'])/1e5:.1f} L more cash before the festival")
    print(f"SUMMARY  base: signed Rs {b['value']/1e5:.1f} L, cash Rs {b['cash']/1e5:.1f} L | stretch: signed Rs {s_value/1e5:.1f} L, cash Rs {s_cash/1e5:.1f} L | dataset fest: confirmed Rs 22.4 L, cash-type Rs 20.0 L, cash recorded Rs 0")


def waterfall():
    """Sequentially apply each strategy lever to the base funnel and record incremental cash before the festival."""
    import copy, io, contextlib
    def quiet(chs, a_s, a_c):
        with contextlib.redirect_stdout(io.StringIO()):
            return run(chs, a_s, a_c, '')
    ch = [
        Channel('Warm', 60, 0.80, 0.85, 0.55, 130_000, 0.55),
        Channel('Creator', 50, 0.65, 0.60, 0.50, 85_000, 0.75),
        Channel('Inbound', 45, 0.65, 0.55, 0.50, 70_000, 0.80),
        Channel('Cold', 200, 0.12, 0.60, 0.15, 100_000, 0.50),
    ]
    steps = []
    terms = [0.30, 0.15]
    t = quiet(ch, *terms); steps.append(('Status quo: base funnel, invoice after event', t['cash'], t['value'], t['hours']))
    terms = [0.85, 0.45]
    t = quiet(ch, *terms); steps.append(('BASE = + Cash-first terms (base level)', t['cash'], t['value'], t['hours']))
    terms = [0.92, 0.55]
    t = quiet(ch, *terms); steps.append(('#1 Cash-first terms (stretch level)', t['cash'], t['value'], t['hours']))
    ch[0].pool, ch[0].win, ch[1].pool, ch[1].win = 90, 0.60, 70, 0.55
    t = quiet(ch, *terms); steps.append(('#2 Partner-referral engine', t['cash'], t['value'], t['hours']))
    ch[0].avg_deal, ch[1].avg_deal, ch[2].avg_deal, ch[3].avg_deal = 160_000, 95_000, 80_000, 110_000
    t = quiet(ch, *terms); steps.append(('#3 Proof-of-ROI packaging (deal size)', t['cash'], t['value'], t['hours']))
    ch[2].pool, ch[2].conv, ch[2].prop, ch[2].win, ch[2].startup_share = 80, 0.70, 0.60, 0.55, 0.85
    t = quiet(ch, *terms); steps.append(('#4 Startup-ecosystem inbound + self-serve', t['cash'], t['value'], t['hours']))
    ch[3].conv = 0.15
    t = quiet(ch, *terms); steps.append(('#5 Targeted AI-assisted outbound', t['cash'], t['value'], t['hours']))
    face = sum(s * p for _, s, p in INVENTORY) + 10 * 75_000 + 300_000
    cap = 0.90 * face
    collect = t['cash'] / t['value']
    final_cash = min(t['value'], cap) * collect
    print('\n=== WATERFALL: cash before festival (Rs) ===')
    prev = None
    for name, cash, value, hours in steps:
        inc = '' if prev is None else f'  (+{(cash - prev)/1e5:5.1f} L)'
        print(f'{name:48} cash {cash/1e5:6.1f} L  signed {value/1e5:6.1f} L  hours {hours:5.0f}{inc}')
        prev = cash
    print(f"{'Inventory cap (90% of Rs ' + f'{face/1e5:.1f}' + ' L face)':48} cash {final_cash/1e5:6.1f} L  ({(final_cash - prev)/1e5:+.1f} L)")
    return steps, final_cash

if __name__ == '__main__':
    waterfall()
