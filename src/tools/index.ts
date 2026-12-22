import { Tool } from './tool';
import { BrushTool, EraserTool } from './brush';
import { MarqueeTool, LassoTool, WandTool } from './select';
import { MoveTool, HandTool, EyedropperTool, BucketTool, GradientTool, SoonTool } from './basic';
import { CropTool, PerspCropTool } from './crop';
import { TextTool } from './text';
import { ShapeTool } from './shape';
import { HealTool } from './heal';
import { BlurTool, SharpenTool, SmudgeTool, DodgeTool, BurnTool, ReplaceTool, StampTool } from './retouch';

/**
 * All tools in toolbar order. In two columns the toolbar goes row by row, so tools that belong together (Blur and Sharpen,
 * Dodge and Burn, Type and Shape) are two in a row here: Smudge, which has no pair, comes after them.
 */
export function createTools(): Tool[] {
  return [
    new MoveTool(),
    new MarqueeTool(),
    new LassoTool(),
    new WandTool(),
    new CropTool(),
    new PerspCropTool(),
    new EyedropperTool(),
    new HealTool(),
    new BrushTool(),
    new ReplaceTool(),
    new StampTool(),
    new EraserTool(),
    new GradientTool(),
    new BucketTool(),
    new BlurTool(),
    new SharpenTool(),
    new DodgeTool(),
    new BurnTool(),
    new TextTool(),
    new ShapeTool(),
    new SmudgeTool(),
    new HandTool(),
  ];
}
