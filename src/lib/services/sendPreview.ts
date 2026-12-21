import { address, networks } from 'bitcoinjs-lib';
import type { TaggedUTXO, WalletState } from '../stores/wallet';
import type { AddressType } from './hdwallet';

type SendWallet = Pick<WalletState, 'network' | 'hdState' | 'utxos' | 'isLoading' | 'error'>;

export interface SendDraft {
  wallet: SendWallet;
  recipient: string;
  amount: string;
  feeRate: number | undefined;
  changeAddress: string;
}

/** A value snapshot: later store updates cannot mutate the reviewed inputs. */
export interface SendReview {
  recipient: string;
  network: SendWallet['network'];
  addressType: AddressType;
  amountSats: number;
  feeRate: number;
  feeSats: number;
  totalSats: number;
  inputCount: number;
  firstInputPath: string;
  utxosJson: string;
  changeAddress: string;
}

export interface SendPreview {
  availableSats: number;
  maxSats: number;
  amountSats: number;
  recipientError: string;
  amountError: string;
  fundingError: string;
  review: SendReview | null;
}

const MAX_SATS = 21_000_000 * 100_000_000;

export function parseBtcAmount(text: string): number {
  const value = text.trim();
  if (!/^(?:\d+(?:\.\d{0,8})?|\.\d{1,8})$/.test(value)) return 0;
  const [whole, fraction = ''] = value.split('.');
  const sats = Number(whole + fraction.padEnd(8, '0'));
  return Number.isSafeInteger(sats) && sats <= MAX_SATS ? sats : 0;
}

/** Accept the address only, never amounts or fees supplied by a scan. */
export function extractRecipient(text: string): string {
  const raw = text.trim().split('|', 1)[0];
  return (/^bitcoin:/i.test(raw) ? raw.slice(8).split('?', 1)[0] : raw).trim();
}

function validAddress(recipient: string, network: SendWallet['network']): boolean {
  if (!recipient || recipient.length > 90) return false;
  try {
    address.toOutputScript(recipient, network === 'mainnet' ? networks.bitcoin : networks.testnet);
    return true;
  } catch {
    return false;
  }
}

export function validFeeRate(rate: number | undefined): rate is number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate <= MAX_SATS / 140;
}

function validInputs(inputs: TaggedUTXO[]): boolean {
  const seen = new Set<string>();
  for (const input of inputs) {
    const key = `${input.txid}:${input.vout}`.toLowerCase();
    if (
      seen.has(key) ||
      !/^[0-9a-f]{64}$/i.test(input.txid) ||
      !Number.isInteger(input.vout) ||
      input.vout < 0 ||
      input.vout > 0xffffffff ||
      !Number.isSafeInteger(input.value) ||
      input.value <= 0 ||
      typeof input.address !== 'string' ||
      !input.address ||
      input.address.includes('|') ||
      typeof input.derivationPath !== 'string' ||
      !input.derivationPath ||
      input.derivationPath.includes('|')
    )
      return false;
    seen.add(key);
  }
  return true;
}

export function previewSend({
  wallet,
  recipient,
  amount,
  feeRate,
  changeAddress,
}: SendDraft): SendPreview {
  const { network, utxos } = wallet;
  const amountSats = parseBtcAmount(amount);
  const to = recipient.trim();
  const preview: SendPreview = {
    availableSats: 0,
    maxSats: 0,
    amountSats,
    recipientError: validAddress(to, network) ? '' : `Enter a valid Bitcoin ${network} address.`,
    amountError: amountSats ? '' : 'Enter a positive BTC amount with up to 8 decimal places.',
    fundingError: '',
    review: null,
  };

  if (wallet.isLoading) return { ...preview, fundingError: 'Updating wallet…' };
  if (wallet.error) return { ...preview, fundingError: 'Refresh the wallet before sending.' };
  if (!utxos.length) return { ...preview, fundingError: 'No spendable funds in this wallet.' };
  const availableSats = utxos.reduce((sum, input) => sum + input.value, 0);
  if (!validInputs(utxos) || availableSats > MAX_SATS) {
    return { ...preview, fundingError: 'Unable to verify wallet inputs. Refresh the wallet.' };
  }
  preview.availableSats = availableSats;
  if (!validFeeRate(feeRate)) return { ...preview, fundingError: 'Choose an available fee rate.' };

  const sorted = [...utxos].sort(
    (a, b) => b.value - a.value || a.txid.localeCompare(b.txid) || a.vout - b.vout,
  );
  let inputSats = 0;
  let inputCount = 0;
  let feeSats = 0;
  // Reprice each added input with the popup's two-output estimate. The best
  // funded prefix also determines Max: tiny inputs can cost more than they add.
  for (const [index, input] of sorted.entries()) {
    inputSats += input.value;
    const count = index + 1;
    const fee = Math.ceil((10 + count * 68 + 2 * 31) * feeRate);
    const net = inputSats - fee;
    preview.maxSats = Math.max(preview.maxSats, net);
    if (!inputCount && net >= amountSats) {
      inputCount = count;
      feeSats = fee;
    }
  }

  if (!preview.maxSats) return { ...preview, fundingError: 'The network fee exceeds available funds.' };
  if (amountSats > preview.maxSats) preview.amountError = 'Amount plus fee exceeds available funds.';
  if (preview.recipientError || preview.amountError) return preview;
  if (!validAddress(changeAddress, network)) {
    return { ...preview, fundingError: 'Unable to derive a change address. Refresh the wallet.' };
  }

  const selected = sorted.slice(0, inputCount);
  preview.review = {
    recipient: to,
    network,
    addressType: wallet.hdState?.addressType ?? 'segwit-native',
    amountSats,
    feeRate,
    feeSats,
    totalSats: amountSats + feeSats,
    inputCount,
    firstInputPath: selected[0].derivationPath,
    utxosJson: JSON.stringify(
      selected.map(({ txid, vout, value, derivationPath, address }) => ({
        txid,
        vout,
        value,
        derivationPath,
        address,
      })),
    ),
    changeAddress,
  };
  return preview;
}

export function sameSendReview(reviewed: SendReview, current: SendReview | null): boolean {
  return current !== null && JSON.stringify(reviewed) === JSON.stringify(current);
}
