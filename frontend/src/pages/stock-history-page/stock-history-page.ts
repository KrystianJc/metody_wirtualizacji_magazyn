import { DatePipe } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { of } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ProductService } from '../../services/product.service';
import { StockMovement } from '../../interfaces/product';

@Component({
  imports: [DatePipe],
  selector: 'app-stock-history-page',
  styleUrl: './stock-history-page.css',
  templateUrl: './stock-history-page.html',
})
export class StockHistoryPage implements OnInit {
  private readonly productService = inject(ProductService);
  protected readonly movements = signal<StockMovement[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);

  ngOnInit(): void {
    this.productService.getStockMovements().pipe(
      catchError((error) => {
        console.error('Nie udało się pobrać historii stanów:', error);
        this.error.set(true);
        return of([]);
      }),
    ).subscribe((items) => {
      this.movements.set(items);
      this.loading.set(false);
    });
  }
}
