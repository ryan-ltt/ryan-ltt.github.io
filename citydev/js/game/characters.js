// The arcs' recurring characters (SPEC §7.15): real places, fictional people. Each face is a role at an issuer
// with a generated name, seeded so the same person speaks every time: the councillor by ward (the same in every
// arc in that ward), the residents' chair and employer by arc, the Metrolinx and provincial faces citywide.
// An arc's `cast` can name its ward, employer, residents' group and developer firm.

import { DEVS } from './contractdata.js';

const FIRST = ['Priya', 'Marcus', 'Wen', 'Fatima', 'Diego', 'Aisha', 'Tomasz', 'Grace', 'Kwame', 'Leila', 'Sean', 'Mei',
  'Rohan', 'Ingrid', 'Tariq', 'Nadia', 'Felix', 'Yusuf', 'Carmen', 'Dmitri', 'Ama', 'Hiroshi', 'Beatriz', 'Owen',
  'Sanjay', 'Elena', 'Kofi', 'Rachel', 'Arjun', 'Lucia', 'Jamal', 'Sofia', 'Andrei', 'Neha', 'Patrick', 'Thandi'];
const LAST = ['Okafor', 'Lindqvist', 'Mehta', 'Castillo', 'Zhou', 'Haddad', 'Kowalczyk', 'Abernathy', 'Mensah', 'Tran',
  'Rahimi', 'Delacroix', 'Nakamura', 'Fitzgerald', 'Osei', 'Petrova', 'Santos', 'Brennan', 'Iqbal', 'Morel',
  'Adeyemi', 'Varga', 'Choudhury', 'MacLeod', 'Ferreira', 'Kim', 'Oyelaran', 'Bergstrom', 'Sutherland', 'Ramos'];

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const personName = (seed) => { const h = hash(seed); return `${FIRST[h % FIRST.length]} ${LAST[(h >>> 8) % LAST.length]}`; };

// A speaker: {name, role, issuer, initials}. def: the arc; home: its home area's first neighbourhood name.
export function speaker(def, who, home) {
  const cast = def.cast ?? {};
  const place = cast.place ?? home ?? def.title;
  const make = (name, role, issuer) => ({ name, role, issuer,
    initials: name.replace(/^(Councillor|The) /, '').split(/\s+/).filter((w) => /^[A-Z]/.test(w)).slice(0, 2).map((w) => w[0]).join('') });
  if (who === 'councillor') {
    const ward = cast.ward ?? place;
    return make(`Councillor ${personName(`ward:${ward}`)}`, `Ward councillor, ${ward}`, 'city');
  }
  if (who === 'mayor') return make("The Mayor's office", 'City of Toronto', 'city');
  if (who === 'director') return make(personName('metrolinx:director'), 'Program director, Metrolinx', 'metrolinx');
  if (who === 'aide') return make(personName('province:aide'), "Minister's aide, Province of Ontario", 'metrolinx');
  if (who === 'developer') {
    const firm = cast.developer ?? DEVS.firms[hash(def.id) % DEVS.firms.length];
    return make(firm, 'Developer', 'developers');
  }
  if (who === 'executive') return make(personName(`exec:${def.id}`), cast.employer ?? `Employer, ${place}`, 'employers');
  if (who === 'freight') return make(personName(`freight:${def.id}`), `Spokesperson, ${cast.freight ?? 'a truckers\' association'}`, 'drivers');
  if (who === 'chair') return make(personName(`chair:${def.id}`), `Chair, ${cast.residents ?? `${place} residents' association`}`, 'community');
  return make(def.title, '', def.lead);
}
