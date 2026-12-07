// Reine Rechenlogik für die Kostenaufteilung. Alle Beträge in Cent.
//
// Aufteilungsart je Ausgabe:
//   'km'     – nach gefahrenen Kilometern (Standard, auch für alte Einträge ohne Angabe)
//   'equal'  – zu gleichen Teilen (bei zwei Personen 50/50)
//   'person' – trägt eine Person allein (splitPersonId)
//
// Welche Kilometer zählen bei 'km'?
//   Tanken:       "Tank zu Tank" – die km seit der vorherigen Tankfüllung bis zu dieser.
//                 Zuordnung über das Datum. Am selben Tag zählt eine Fahrt noch zu dieser Füllung,
//                 außer sie wurde nach dem Tanken eingetragen.
//   Andere Kosten: alle km, die bis zum Datum der Ausgabe gefahren wurden.
// Gibt es im jeweiligen Abschnitt keine km, wird nach allen bisherigen km bzw. 50/50 geteilt.
//
// Ausgleichszahlungen sind reine Überweisungen und ändern keine Anteile – es ist also egal,
// wann ihr ausgleicht.

const isFuel = (e) => e.category === 'tanken' && splitMode(e) === 'km';
const byDate = (a, b) => a.date.localeCompare(b.date)
  || (a.createdAt ?? 0) - (b.createdAt ?? 0) || String(a.id ?? '').localeCompare(String(b.id ?? ''));

function kmOf(trips, ids) {
  const km = Object.fromEntries(ids.map((id) => [id, 0]));
  const sharedKm = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const t of trips) {
    const dist = Math.max(0, t.end - t.start);
    if (t.shared) {
      // Gemeinsame Fahrt: Kilometer werden gleichmäßig auf alle verteilt.
      for (const id of ids) { km[id] += dist / ids.length; sharedKm[id] += dist / ids.length; }
    } else if (t.driverId in km) {
      km[t.driverId] += dist;
    }
  }
  return { km, sharedKm };
}

/** Anteile 0…1 aus km; null, wenn keine km. */
function fractions(km, ids) {
  const total = ids.reduce((s, id) => s + km[id], 0);
  return total > 0 ? Object.fromEntries(ids.map((id) => [id, km[id] / total])) : null;
}

/**
 * Ordnet jede Ausgabe ihren Anteilen zu.
 * Ergebnis: Map(Ausgabe → { shares: {personId: Cent}, basis: {personId: km} | null, from, to }),
 * dazu die Fahrten nach der letzten Tankfüllung (noch nicht verrechnet).
 */
export function allocate(state) {
  const { people, trips, expenses } = state;
  const ids = people.map((p) => p.id);
  const equal = Object.fromEntries(ids.map((id) => [id, 1 / ids.length]));
  const result = new Map();
  if (ids.length === 0) return { result, pendingTrips: [] };

  const sortedTrips = [...trips].sort(byDate);
  const tripsUntil = (date) => sortedTrips.filter((t) => t.date <= date);

  // Tank zu Tank: jede Fahrt gehört zur ersten Tankfüllung am selben Tag oder danach.
  const fuels = expenses.filter((e) => isFuel(e) && ids.includes(e.paidById)).sort(byDate);
  const buckets = fuels.map(() => []);
  const pendingTrips = [];
  // Gleicher Tag: zählt zur Füllung, außer die Fahrt wurde erst nach dem Tanken eingetragen.
  const before = (t, f) => t.date < f.date
    || (t.date === f.date && !(t.createdAt && f.createdAt && t.createdAt > f.createdAt));
  for (const t of sortedTrips) {
    const i = fuels.findIndex((f) => before(t, f));
    if (i === -1) pendingTrips.push(t); else buckets[i].push(t);
  }

  const share = (e, frac) => Object.fromEntries(ids.map((id) => [id, e.amountCents * frac[id]]));

  fuels.forEach((f, i) => {
    const { km } = kmOf(buckets[i], ids);
    const frac = fractions(km, ids) ?? fractions(kmOf(tripsUntil(f.date), ids).km, ids) ?? equal;
    result.set(f, {
      shares: share(f, frac), basis: km,
      from: i > 0 ? fuels[i - 1].date : null, to: f.date, trips: buckets[i],
    });
  });

  for (const e of expenses) {
    if (result.has(e) || !ids.includes(e.paidById)) continue;
    const mode = splitMode(e);
    if (mode === 'person' && ids.includes(e.splitPersonId)) {
      result.set(e, { shares: Object.fromEntries(ids.map((id) => [id, id === e.splitPersonId ? e.amountCents : 0])), basis: null });
    } else if (mode === 'equal' || mode === 'person') {
      result.set(e, { shares: share(e, equal), basis: null });
    } else {
      const { km } = kmOf(tripsUntil(e.date), ids);
      result.set(e, { shares: share(e, fractions(km, ids) ?? equal), basis: km, from: null, to: e.date });
    }
  }
  return { result, pendingTrips };
}

/** Wer wie viel von einer (auch noch nicht gespeicherten) Ausgabe trägt. */
export function expenseShares(state, expense) {
  if (state.people.length === 0) return { shares: {}, basis: null };
  const expenses = state.expenses.filter((e) => !expense.id || e.id !== expense.id).concat([expense]);
  return allocate({ ...state, expenses }).result.get(expense) ?? { shares: {}, basis: null };
}

export function computeSplit(state) {
  const { people, trips, expenses, payments } = state;
  if (people.length === 0) return [];
  const ids = people.map((p) => p.id);
  const { result, pendingTrips } = allocate(state);

  const costShare = Object.fromEntries(ids.map((id) => [id, 0]));
  const paid = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const e of expenses) {
    const a = result.get(e);
    if (!a) continue;
    paid[e.paidById] += e.amountCents;
    for (const id of ids) costShare[id] += a.shares[id];
  }

  const sent = Object.fromEntries(ids.map((id) => [id, 0]));
  const received = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const pay of payments) {
    if (pay.fromId in sent && pay.toId in received) {
      sent[pay.fromId] += pay.amountCents;
      received[pay.toId] += pay.amountCents;
    }
  }

  const all = kmOf(trips, ids);
  const kmShare = fractions(all.km, ids) ?? Object.fromEntries(ids.map((id) => [id, 1 / ids.length]));
  const pending = kmOf(pendingTrips, ids).km;

  return people.map((p) => ({
    person: p,
    km: all.km[p.id],
    sharedKm: all.sharedKm[p.id],
    kmShare: kmShare[p.id],
    pendingKm: pending[p.id],
    costShare: costShare[p.id],
    paid: paid[p.id],
    sent: sent[p.id],
    received: received[p.id],
    // Positiv: bekommt Geld. Negativ: muss zahlen.
    balance: paid[p.id] + sent[p.id] - received[p.id] - costShare[p.id],
  }));
}

/** Datum der letzten Tankfüllung (nach km verteilt) oder null. */
export function lastFuelDate(state) {
  const dates = state.expenses.filter(isFuel).map((e) => e.date).sort();
  return dates.length ? dates[dates.length - 1] : null;
}

/** Aufteilungsart einer Ausgabe; alte Einträge ohne Angabe werden nach km verteilt. */
export function splitMode(expense) {
  return expense.split === 'equal' || expense.split === 'person' ? expense.split : 'km';
}

/** Möglichst wenige Überweisungen, um alle Salden auszugleichen. */
export function settle(lines, toleranceCents = 0.5) {
  const creditors = lines.filter((l) => l.balance > toleranceCents)
    .map((l) => ({ person: l.person, amount: l.balance }))
    .sort((a, b) => b.amount - a.amount);
  const debtors = lines.filter((l) => l.balance < -toleranceCents)
    .map((l) => ({ person: l.person, amount: -l.balance }))
    .sort((a, b) => b.amount - a.amount);

  const transfers = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = Math.min(debtors[i].amount, creditors[j].amount);
    const cents = Math.round(amount);
    if (cents > 0) transfers.push({ from: debtors[i].person, to: creditors[j].person, amountCents: cents });
    debtors[i].amount -= amount;
    creditors[j].amount -= amount;
    if (debtors[i].amount <= toleranceCents) i++;
    if (creditors[j].amount <= toleranceCents) j++;
  }
  return transfers;
}

/** "12,50" / "12.50" / "1.234,56 €" → Cent, oder null. */
export function parseAmountCents(text) {
  let s = String(text).replace(/[€\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return cents > 0 ? cents : null;
}

/** "123.456" / "123 456" → 123456, oder null. */
export function parseOdometer(text) {
  const digits = String(text).replace(/\D/g, '');
  return digits ? Number(digits) : null;
}
