/** 여러 게스트 가운데 한 명만 제어하게 한다. 새로 접속하거나 요청한 게스트가 제어권을 가진다. */
export class ControlTurns {
  /** 마지막에 제어한 순서. 맨 뒤가 지금 제어하는 게스트다. */
  private order: string[] = [];

  get controller(): string | null {
    return this.order[this.order.length - 1] ?? null;
  }

  join(guest: string) {
    this.leave(guest);
    this.order.push(guest);
  }

  leave(guest: string) {
    this.order = this.order.filter((other) => other !== guest);
  }

  take(guest: string) {
    if (this.order.includes(guest)) this.join(guest);
  }

  /** 바로 전에 제어하던 게스트에게 돌려준다. */
  release(guest: string) {
    if (this.controller !== guest) return;
    this.leave(guest);
    this.order.unshift(guest);
  }
}
