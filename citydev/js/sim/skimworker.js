// The next period's car times (roads.js skimJob), worked out beside the simulation: a second or two of work a period,
// which at top speed held up the clock. The page starts it and hands it a port to the simulation (main.js). In:
// skimJob's arguments, flows packed. Out: {id, r: its result, toll}.

import { skimJob, skimScratch, unpackFlows } from './roads.js';

onmessage = ({ data: port }) => { port.onmessage = ({ data }) => work(port, data); };

function work(port, m) {
  const R = { ...m.R, ...skimScratch(m.R) };
  const steps = skimJob(R, m.times, m.flows && unpackFlows(R.Z, m.flows), m.period, m.lanes, m.tolls,
    m.freight && { flows: unpackFlows(R.Z, m.freight.flows), per: m.freight.per });
  let s = steps.next();
  while (!s.done) s = steps.next();
  const r = s.value;
  const toll = r.skim.toll ?? null; // (a property of the table: lost on the way unless sent beside it)
  port.postMessage({ id: m.id, r, toll }, [r.skim, r.learned, r.ratio, r.volume, r.trucks, toll].filter(Boolean).map((a) => a.buffer));
}
