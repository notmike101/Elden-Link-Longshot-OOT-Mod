/**
 * Type-check the preview template before baking. For a runnable preview, use
 * tools/import.ps1: importer/bake.py writes clip.ts and the referenced pose models.
 */
export declare const clip: {
    fps: number;
    seconds: number;
    frames: Array<string>;
};
