import {describe,expect,it} from 'vitest';
import {DeleteConfirmation} from '../apps/mobile/features/photos/confirmation';

describe('photo delete confirmation lifetime',()=>{
  it('rejects acceptance after background/unmount and accepts only a fresh active ticket',()=>{
    const confirmation=new DeleteConfirmation(),old=confirmation.open(true)!;
    confirmation.cancel();const next=confirmation.open(true)!;
    expect(confirmation.accept(old,true)).toBe(false);
    expect(confirmation.accept(next,true)).toBe(true);
    expect(confirmation.accept(next,true)).toBe(false);
  });

  it('prevents duplicate prompts and refuses a confirmation while inactive',()=>{
    const confirmation=new DeleteConfirmation();
    expect(confirmation.open(false)).toBeUndefined();
    const ticket=confirmation.open(true)!;
    expect(confirmation.open(true)).toBeUndefined();
    expect(confirmation.accept(ticket,false)).toBe(false);
    expect(confirmation.open(true)).toBeDefined();
  });

  it('ignores a late dismissal from an older alert',()=>{
    const confirmation=new DeleteConfirmation(),old=confirmation.open(true)!;
    confirmation.dismiss(old);const next=confirmation.open(true)!;
    confirmation.dismiss(old);
    expect(confirmation.accept(next,true)).toBe(true);
  });
});
