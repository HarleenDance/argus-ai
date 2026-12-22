from fastapi import FastAPI
from summary import summary

app = FastAPI()


@app.get("/orders")
def get_orders(orders: list[float]):
    return summary(orders)
