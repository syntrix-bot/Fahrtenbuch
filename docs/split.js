// Reine Rechenlogik für die Kostenaufteilung. Alle Beträge in Cent.
//
// Abrechnungszeiträume: Jede Ausgleichszahlung schließt einen Zeitraum ab. Fahrten und Kosten
// gehören zu dem Zeitraum, in dem sie eingetragen wurden (createdAt). Innerhalb eines Zeitraums
// werden die Kosten nach den km DIESES Zeitraums verteilt – nach einem Ausgleich beginnt also
// alles wieder bei 0. Sollte ein abgeschlossener Zeitraum später nicht mehr exakt aufgehen
// (z. B. weil eine alte Fahrt nachträglich geändert wurde), wird der Rest als Übertrag mitgenommen.
//
// Aufteilungsart je Ausgabe:
//   'km'     – nach Anteil der gefahrenen Kilometer im Zeitraum (Standard, auch für alte Einträge)
//   'equal'  – zu gleichen Teilen (bei zwei Personen 50/50)
//   'person' – trägt eine Person allein (splitPersonId)

function dayStart(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(y, m - 1, d).getTime() || 0;
}

/** Wann ein Eintrag erfasst wurde. Alte Einträge ohne Zeitstempel: Beginn ihres Datums. */
export const itemTime = (item) => item.createdAt ?? dayStart(item.date);

/** Zeitpunkt, an dem ein Ausgleich den Zeitraum abschließt. Alte Zahlungen: Ende ihres Datums. */
export const paymentCutoff = (pay) => pay.cutoff ?? dayStart(pay.date) + 86_400_000 - 1;

function periods(state) {
  const { people, trips, expenses, payments } = state;
  const ids = people.map((p) => p.id);
  const zero = () => Object.fromEntries(ids.map((id) => [id, 0]));
  const cutoffs = [...new Set(payments.map(paymentCutoff))].sort((a, b) => a - b);
  const indexOf = (item) => {
    const t = itemTime(item);
    let i = 0;
    while (i < cutoffs.length && t > cutoffs[i]) i++;
    return i;
  };
  const list = Array.from({ length: cutoffs.length + 1 }, (_, i) => ({
    start: i > 0 ? cutoffs[i - 1] : null,
    km: zero(), sharedKm: zero(), paid: zero(), costShare: zero(), kmShare: {}, expenses: [],
  }));

  for (const t of trips) {
    const per = list[indexOf(t)];
    const dist = Math.max(0, t.end - t.start);
    if (t.shared) {
      // Gemeinsame Fahrt: Kilometer werden gleichmäßig auf alle verteilt.
      for (const id of ids) { per.km[id] += dist / ids.length; per.sharedKm[id] += dist / ids.length; }
    } else if (t.driverId in per.km) {
      per.km[t.driverId] += dist;
    }
  }
  for (const e of expenses) {
    if (!ids.includes(e.paidById)) continue; // nur Kosten mit bekanntem Zahler
    const per = list[indexOf(e)];
    per.paid[e.paidById] += e.amountCents;
    per.expenses.push(e);
  }
  for (const per of list) {
    const totalKm = ids.reduce((s, id) => s + per.km[id], 0);
    // Ohne gefahrene km im Zeitraum wird gleichmäßig aufgeteilt.
    for (const id of ids) per.kmShare[id] = totalKm > 0 ? per.km[id] / totalKm : 1 / ids.length;
    for (const e of per.expenses) {
      const shares = sharesFor(e, ids, per.kmShare);
      for (const id of ids) per.costShare[id] += shares[id];
    }
  }
  return { list, indexOf };
}

function sharesFor(expense, ids, kmShare) {
  const out = Object.fromEntries(ids.map((id) => [id, 0]));
  const split = splitMode(expense);
  if (split === 'person' && expense.splitPersonId in out) out[expense.splitPersonId] = expense.amountCents;
  else if (split === 'equal') for (const id of ids) out[id] = expense.amountCents / ids.length;
  else for (const id of ids) out[id] = expense.amountCents * kmShare[id];
  return out;
}

/** Wer wie viel von einer (auch noch nicht gespeicherten) Ausgabe trägt – im Zeitraum dieser Ausgabe. */
export function expenseShares(state, expense) {
  if (state.people.length === 0) return {};
  const { list, indexOf } = periods(state);
  const per = list[indexOf(expense)];
  return sharesFor(expense, state.people.map((p) => p.id), per.kmShare);
}

/** Beginn des aktuellen Abrechnungszeitraums (Zeitpunkt des letzten Ausgleichs) oder null. */
export function currentPeriodStart(state) {
  const cutoffs = state.payments.map(paymentCutoff);
  return cutoffs.length ? Math.max(...cutoffs) : null;
}

export function computeSplit(state) {
  const { people, payments } = state;
  if (people.length === 0) return [];
  const { list } = periods(state);
  const cur = list[list.length - 1];

  const sent = {}, received = {};
  for (const p of people) { sent[p.id] = 0; received[p.id] = 0; }
  for (const pay of payments) {
    if (pay.fromId in sent && pay.toId in received) {
      sent[pay.fromId] += pay.amountCents;
      received[pay.toId] += pay.amountCents;
    }
  }

  return people.map((p) => {
    // Was aus abgeschlossenen Zeiträumen noch offen ist (normalerweise 0).
    const carry = list.slice(0, -1).reduce((s, per) => s + per.paid[p.id] - per.costShare[p.id], 0)
      + sent[p.id] - received[p.id];
    return {
      person: p,
      // Alles Folgende bezieht sich auf den aktuellen Zeitraum seit dem letzten Ausgleich:
      km: cur.km[p.id],
      sharedKm: cur.sharedKm[p.id],
      kmShare: cur.kmShare[p.id],
      costShare: cur.costShare[p.id],
      paid: cur.paid[p.id],
      carry,
      // Positiv: bekommt Geld. Negativ: muss zahlen.
      balance: cur.paid[p.id] - cur.costShare[p.id] + carry,
    };
  });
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
