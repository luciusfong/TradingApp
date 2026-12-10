import { contractOf, frontContract, rollTime } from '../../src/lib/futures.ts';

// Feed every roll boundary to the Android cross-check, including years with leap days.
for (const root of ['CL', 'ES', 'NQ', 'GC', 'HG', 'ZN', 'UB']) {
  for (let year = 2024; year <= 2033; year++) {
    for (let month = 1; month <= 12; month++) {
      const contract = contractOf(root, year, month);
      const time = rollTime(contract);
      console.log([root, contract.yahoo, time, frontContract(root, time - 1).yahoo, frontContract(root, time).yahoo].join(' '));
    }
  }
}
