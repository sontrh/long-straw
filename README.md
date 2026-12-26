<p align="center">
  <img src="web/logo.svg" alt="Long Straw logo: a hand holding straws, one of them longer" width="150">
</p>

<h1 align="center">Long Straw</h1>

<p align="center"><strong>Token launches decided by drawing straws. Everyone can check the draw. Nobody can see who won.</strong></p>

<p align="center">
  <a href="https://github.com/sontrh/long-straw/actions/workflows/ci.yml"><img src="https://github.com/sontrh/long-straw/actions/workflows/ci.yml/badge.svg" alt="ci"></a>
</p>

Long Straw is a launcher for [Flap Pool Launch](https://docs.flap.sh) on BNB Chain. Everybody buys one ticket at one price. A public random beacon fixes the length of every ticket's straw, and the longest straws win a seat in the launch. Winners claim from a new wallet with a zero-knowledge proof that says "one of these tickets is mine, and this is its straw", and not which one.

**[Try it in your browser](https://sontrh.github.io/long-straw/#/try)**: the real contracts and a live random beacon, no wallet needed. It takes a minute.

An entry for the [BNB Privacy Hackathon](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon), Flap track.

## Contents

- [The problem](#the-problem)
- [How it works](#how-it-works)
- [Who can see what](#who-can-see-what)
- [The proof](#the-proof)
- [When something goes wrong](#when-something-goes-wrong)
- [Try it](#try-it)
- [Tests](#tests)
- [Limits](#limits)
- [Prior art](#prior-art)
- [Deployment](#deployment)
- [Layout](#layout)
- [License](#license)

## The problem

When a launch has more buyers than room, a raffle is the fair way out: it does not reward bots, and it does not go to whoever pays the most gas. But a raffle has to choose:

- **Publish the winners**, and hand everybody a list of wallets that hold a fresh position. They can be copied, targeted by scammers, watched until they sell, and tied to everything else their owner did.
- **Keep the winners secret**, and ask everybody to believe that the draw was fair and that the team's friends did not win it.

Long Straw keeps the proof and drops the list.

## How it works

```
wallet you use       --enter(public key), one ticket each-->  launcher       the price, a tip, some gas money
drand, round N       --signature-------------------------->   launcher       fixed when the draw began, public after it closed
new wallet's address --claim(proof), through a relay------>   launcher       "one of these keys is mine, this is its straw"
anyone               --launch----------------------------->   Flap Portal    winners' money + half of the supply = the pool
                                                              launcher  -->  new wallets: tokens for seats, money for the rest
```

1. **Enter.** A ticket is a secret number `x`. The entry publishes `x·G` and pays the price.
2. **Draw.** The launcher names the round of [drand](https://drand.love) that will decide when the draw begins: the first one at least 30 seconds after entries close. Anyone can bring its signature. The contract checks it and takes its hash as the seed.
3. **Show your straw.** The seed gives a point `H` that nobody knew before. Your straw is the hash of `x·H`. You could not know it when you entered, and you cannot change it now. The claim proves that `x` belongs to one of the tickets, shows the straw, and names a new wallet. Until the window ends, the longest straws hold the seats, and a longer one takes over from the shortest.
4. **Launch.** Once the window is over, or everybody has shown their straw, anyone can launch. The winners' money and half of the supply open the pool on PancakeSwap, and Flap burns the LP in the same transaction. The other half is split evenly between the seats, so every winner pays exactly the opening price.

Nobody runs it. The launcher has no owner, no pause and no upgrade, and every step after entering can be done by anyone. The tip in each ticket pays whoever carries the claim to the chain, so the new wallet does not need gas to claim. It also receives a little BNB with the claim, so it can move its tokens without being funded from a wallet that somebody knows.

The creator gets no free tokens and no early buy. They earn the trading tax, 1% to 5%, for the first 30 days.

### Terms the creator sets

| | |
|---|---|
| Ticket price and currency | anything Flap accepts for a pool: BNB, or a dollar |
| Seats | how many of the longest straws win |
| Time to enter | up to 3 days |
| Time to show straws | 10 minutes to 7 days |
| Tax | 1% to 5%, for 30 days, to the creator |
| Gate | optional: a token that entrants must hold, such as Binance's [BABT](https://developers.binance.com/docs/babt/introduction), which one verified person has once |

## Who can see what

| | Sees | Cannot tell |
|---|---|---|
| Anyone reading the chain | who entered; every straw shown; the new wallets, and which of them won | which ticket a straw belongs to, or whether a given entrant won |
| The creator, and other entrants | the same | the same |
| Whoever carries a claim | the same, some seconds earlier. They cannot change the recipient: the proof is made for that one | whose claim it is |
| A Nostr relay | the claim, and the IP address it came from | which ticket it belongs to |
| The RPC node | the IP address a page is read from | which ticket it cares about: the page reads everybody's |

You hide among the tickets in your box. Tickets are dealt into boxes of up to 255 after the draw, by the seed, so nobody can arrange to share a box with somebody. Up to 255 tickets there is one box, and you hide among all of them.

What shows afterwards is up to the winner. Sending the tokens home, from the new wallet to the old one, tells the whole story. So the contract refuses to pay a wallet that entered, winners and losers alike: if losers could take their refund at home, the winners would be whoever is left.

## The proof

A one-out-of-many proof ([Groth and Kohlweiss 2015](https://eprint.iacr.org/2014/764)) with base-4 digits ([Bootle et al. 2015](https://eprint.iacr.org/2015/643)) and a linking tag in the way of [Triptych](https://eprint.iacr.org/2020/018). For a box of keys `M_0 … M_n`, it shows knowledge of `l` and `x` with `M_l = x·G` and `tag = x·H`, and says nothing about `l`. One ticket has one tag, so it has one straw and can be claimed once.

There is no circuit and no trusted setup. The verifier is [one Solidity file](src/lib/OneOfMany.sol), whose equations are folded into a single multi-scalar multiplication:

| Hiding among | Proof | Gas for the check |
|---|---|---|
| 16 tickets | 1,152 bytes | 330,000 |
| 64 tickets | 1,440 bytes | 715,000 |
| 255 tickets | 1,728 bytes | 2,140,000, about 0.0001 BNB at mainnet's 0.05 gwei |

It is made in the browser, in about a second.

**Why BLS12-381.** On 6 December 2026 the Ethereum Foundation [asked projects to treat BN254 as insecure](https://blog.ethereum.org/2026/12/06/bn254-security-warning) and to move away from it. No attack has been published. BN254 is the curve under most zero-knowledge apps on EVM chains. Long Straw does not use it: the proof and the beacon check both use BLS12-381, through the [EIP-2537](https://eips.ethereum.org/EIPS/eip-2537) precompiles that BNB Chain already has.

## When something goes wrong

| If this happens | then |
|---|---|
| Your straw is too short | your money goes to your new wallet, without waiting for the launch |
| You show it too late, even a year later | the same |
| Fewer than 8 enter | the draw is called off, and everybody gets everything back |
| The beacon does not come within a day | the same |
| Flap turns the launch down, or nobody launches within a day | every ticket's money goes back |
| The site, the bot or the relays are gone | anyone can call the contract, and a claim can be carried by hand |

## Try it

- **[Practice round](https://sontrh.github.io/long-straw/#/try)**: you against 15 made-up players. The page runs the contracts of `src/` in an EVM of its own and asks drand for a real beacon. At the end it lets you try to cheat, and to point at a winner.
- **[Live draws](https://sontrh.github.io/long-straw/#/draws)** on BNB Testnet, on Flap's own test Portal. Tickets are paid in Flap's test dollars, which the page mints for you, so you only need a little [test BNB](https://www.bnbchain.org/en/testnet-faucet) for gas. Our bots join every draw there, so you never have to find a crowd. Theirs is not a crowd to hide in: they are for practice.
- **[Start a draw](https://sontrh.github.io/long-straw/#/new)** of your own.

### Run a carrier

Whoever runs one earns the tips, and the draws need only one that is honest:

```sh
npm ci
CARRIER_KEY_FILE=~/carrier.key node bot/carrier.mjs
```

It brings the beacon, gathers claims from the relays, carries them in shuffled batches, launches, and pays everybody out.

## Tests

```sh
git clone --recursive https://github.com/sontrh/long-straw && cd long-straw
npm ci
forge test          # the contracts
npm test            # the JavaScript
```

- **The contracts**, 57 tests. Real drand beacons, proofs made by the page's code and by a second prover written in Solidity, every refusal, every way to a refund, and a fuzz test that checks after each step that the contract holds what it owes.
- **On a copy of BNB Testnet**, 3 tests against Flap's real Portal: a draw paid in dollars, one paid in BNB, and one that Flap refuses. Set `BSC_TESTNET_RPC_URL` to run them.
- **End to end**, in real time, with a live beacon: `npm run e2e` plays whole draws with the real bot, from code and from a real browser.
- **Do the tests notice?** The contracts were broken on purpose in 43 ways, one at a time: a missing equation in the proof, one seat too many, a payment made twice. The tests caught every one.

## Limits

- **It has not been audited.** It runs on BNB Testnet, with play money. On mainnet, Flap reviews each factory before it lets it launch.
- **It hides who won, not who entered.** Entering is a public transaction.
- **A crowd is only as good as its members.** If one person holds most of the tickets, everybody else hides among the few that are left.
- **One ticket per wallet is not one per person.** Without a gate, somebody with many wallets has many tickets. They pay for each, and all have the same chance.
- **Timing can give you away.** If you claim the minute you come online, somebody who watches both can guess. Claim when others do. The bot carries claims in shuffled batches for the same reason.
- **drand has to be honest.** A threshold of its [operators](https://drand.love/docs/) working together could know the beacon early and pick lucky tickets.
- **Straws nobody shows** go to nobody: the next longest takes the seat. Their money stays in the contract until the ticket is shown.
- **The secret is the ticket.** It comes from a wallet signature, so most wallets can make it again. Some, such as wallets that split the key, sign differently each time: save the ticket file.

## Prior art

- Paradigm's [guide to NFT launches](https://www.paradigm.xyz/2021/10/a-guide-to-designing-effective-nft-launches) argued for raffles that are fair, checkable and kind to the gas market. Long Straw is that, without the public list of winners.
- Hidden winners that prove it later come from block production: [single secret leader election](https://eprint.iacr.org/2020/025), and the ring VRF of Polkadot's [Sassafras](https://eprint.iacr.org/2023/002). This is the same idea for people instead of validators.
- [Semaphore](https://semaphore.pse.dev) proves membership with a nullifier in the same way. It uses a circuit over BN254.

## Deployment

| | BNB Testnet |
|---|---|
| Factory | not deployed yet |
| Flap Portal | [`0x000042108465206185A077Edc3F3fd2b49060000`](https://testnet.bscscan.com/address/0x000042108465206185A077Edc3F3fd2b49060000) |

## Layout

| | |
|---|---|
| `src/StrawLauncher.sol` | one draw, from the first ticket to the last payment |
| `src/StrawFactory.sol` | makes a launcher for each `Portal.newLauncher` |
| `src/lib/` | the proof, the beacon check, the shuffle, and the curve's precompiles |
| `src/flap/` | Flap's interfaces and base contracts, unchanged from their [example repository](https://github.com/flap-sh/FlapPoolLaunchVaultExample) (MIT) |
| `js/` | the prover, tickets, relays and chain access, used by the site, the bot and the tests |
| `bot/` | `carrier.mjs` keeps draws moving, `crowd.mjs` plays along on testnet, `deploy.mjs` deploys |
| `web/` | the site: no framework, no server, no tracking |

## License

[MIT](LICENSE). The fonts in `web/fonts/` are under the [SIL Open Font License](web/fonts/OFL.txt).
