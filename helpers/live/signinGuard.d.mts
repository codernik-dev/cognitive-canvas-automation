// Types for signinGuard.mjs (plain JS so helpers/live/signin.mjs, run by Node directly, can use it too).
export declare const CODE_BOX: string
export declare const GAP_MS: number
export declare const TOO_MANY_WAIT_MS: number
export declare const captchaTestKey: () => string | undefined
export declare const NO_KEY: string
export declare const HIDE_CODE_BOX: string
export declare const saysTooMany: (text: unknown) => boolean
export declare function signInTurn(): Promise<void>
export declare function tooMany(): void
