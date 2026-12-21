/*
 * Reset and vector table for Cortex-M3/M4 (STM32F1, GD32F30x). Only the
 * interrupts the port uses have handlers; any other one stops in a loop, and
 * the watchdog restarts the chip.
 */
#include <stdint.h>
#include <string.h>

extern uint32_t _sidata[], _sdata[], _edata[], _sbss[], _ebss[], _estack[];
int main(void);
void Reset_Handler(void);
void Default_Handler(void);
void SysTick_Handler(void);
void USART1_IRQHandler(void);

void Default_Handler(void)
{
    for (;;) { }
}

#define N_IRQ 60
static void (*const vectors[16 + N_IRQ])(void);

void Reset_Handler(void)
{
    /* Our vector table, wherever we were started from: the ROM bootloader's
     * Go command jumps here with its own table still mapped at address 0. */
    *(volatile uint32_t *)0xE000ED08u = (uint32_t)(uintptr_t)vectors;
#if defined(__ARM_FP)
    /* the VM uses the FPU: turn it on before any code can touch it */
    *(volatile uint32_t *)0xE000ED88u |= 0xFu << 20;
    __asm__ volatile("dsb\n\tisb");
#endif
    memcpy(_sdata, _sidata, (size_t)((char *)_edata - (char *)_sdata));
    memset(_sbss, 0, (size_t)((char *)_ebss - (char *)_sbss));
    main();
    for (;;) { }
}

__attribute__((section(".isr_vector"), used))
static void (*const vectors[16 + N_IRQ])(void) = {
    (void (*)(void))(uintptr_t)_estack,
    Reset_Handler,
    Default_Handler, /* NMI */
    Default_Handler, /* HardFault */
    Default_Handler, /* MemManage */
    Default_Handler, /* BusFault */
    Default_Handler, /* UsageFault */
    0, 0, 0, 0,
    Default_Handler, /* SVC */
    Default_Handler, /* DebugMon */
    0,
    Default_Handler, /* PendSV */
    SysTick_Handler,
    [16 ... 16 + 36] = Default_Handler,
    [16 + 37] = USART1_IRQHandler,       /* IRQ 37 */
    [16 + 38 ... 16 + N_IRQ - 1] = Default_Handler,
};
