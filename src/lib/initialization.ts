/**
 * Application Initialization
 * Sets up all services and stores (QR-based, no backend required)
 */

import { storage } from './services/storage';
import { initializeDeviceStore } from './stores/device';
import { initializeWalletStore } from './stores/wallet';

export interface InitializationResult {
  success: boolean;
  error?: string;
}

/**
 * Initialize the application
 * This should be called once when the extension loads
 */
export async function initializeApp(): Promise<InitializationResult> {
  try {
    console.log('[App] Starting initialization...');

    // Step 1: Initialize Chrome storage
    console.log('[App] Initializing storage...');
    await storage.init();

    // Step 2: Load device and wallet stores from storage
    console.log('[App] Loading stores...');
    await initializeDeviceStore();
    await initializeWalletStore();

    // The caller starts discovery or a single refresh after unlock and provider selection.
    console.log('[App] Initialization complete (QR-based mode)');
    return { success: true };

  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[App] Initialization error:', message);
    return {
      success: false,
      error: message
    };
  }
}
